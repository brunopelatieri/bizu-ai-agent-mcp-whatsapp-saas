#!/usr/bin/env node
// Gera as rules do Cursor (`.cursor/rules/*.mdc`) a partir de `.claude/rules/*.md`, a única fonte.
//
//   npm run rules:sync    grava o que falta ou mudou e apaga o `.mdc` gerado que ficou sem fonte
//   npm run rules:check   compara sem gravar e sai com 1 se houver diferença
//   --root <pasta>        outra árvore (é o que os testes usam)
//
// Desenho: docs/specs/otimizacao-contexto/spec-formatos.md, "Sincronia com o Cursor".

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE_DIR = ".claude/rules";
export const TARGET_DIR = ".cursor/rules";
/** `.mdc` sem par em `.claude/rules/`: o script não os gera, não os muda e não os apaga. */
export const HANDWRITTEN = ["ai-context-governance.mdc", "karpathy-guidelines.mdc"];

/** Começo do comentário que marca um `.mdc` gerado: só esses podem ser apagados. */
const MARKER = `<!-- Gerado de \`${SOURCE_DIR}/`;

/** Frontmatter estrito: só `description:` (uma linha) e `paths:` (lista), as duas obrigatórias. */
export function parseRule(text, file) {
  const fail = (message) => {
    throw new Error(`${file}: ${message}`);
  };
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  if (!match) fail("sem frontmatter na primeira linha (confira se o arquivo não começa com BOM)");

  let description;
  let paths;
  let inPaths = false;
  for (const line of match[1].split("\n")) {
    // Glob sempre entre aspas: sem elas, `**/*.ts` é um alias em YAML.
    const item = /^\s+-\s+(?:"([^"]+)"|'([^']+)')\s*$/.exec(line);
    const value = /^description:\s+(\S.*?)\s*$/.exec(line)?.[1];
    if (item && inPaths) paths.push(item[1] ?? item[2]);
    else if (value && description === undefined) {
      // YAML inválido faria a rule perder o frontmatter: aspas em par, ou nada que as peça.
      const quoted = /^(?:"[^"\\]*"|'[^']*')$/.test(value);
      if (!quoted && /: |:$| #|^["'#,?[\]{}>|*&!%@`-]/.test(value)) fail("ponha a `description` entre aspas");
      description = value;
      inPaths = false;
    } else if (/^paths:\s*$/.test(line) && paths === undefined) {
      paths = [];
      inPaths = true;
    } else fail(`linha não aceita no frontmatter: \`${line}\``);
  }
  if (description === undefined) fail("falta `description:`");
  if (!paths?.length) fail("falta `paths:` com ao menos uma entrada");
  return { description, paths, body: text.replace(/\r\n/g, "\n").slice(match[0].length) };
}

/** O Cursor separa os globs por vírgula, então `{a,b}` vira um glob por opção. */
function expandBraces(glob) {
  const match = /\{([^{}]*)\}/.exec(glob);
  if (!match) return [glob];
  return match[1].split(",").flatMap((option) => expandBraces(glob.replace(match[0], () => option)));
}

/** O `.mdc` de uma rule. `name` é o caminho dentro de `.claude/rules/`, sem o `.md`. */
export function renderMdc(name, { description, paths, body }) {
  const globs = paths.flatMap(expandBraces);
  const broken = globs.find((glob) => /[{},]/.test(glob));
  if (broken) throw new Error(`${SOURCE_DIR}/${name}.md: glob que o Cursor não lê: ${broken}`);
  return [
    "---",
    `description: ${description}`,
    `globs: ${globs.join(",")}`,
    "alwaysApply: false",
    "---",
    "",
    `${MARKER}${name}.md\`: edite lá e rode \`npm run rules:sync\`. -->`,
    body,
  ].join("\n");
}

/** Arquivos de uma pasta e das subpastas, com `/`, ou nada se ela não existe. */
function list(dir, extension) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(extension))
    .sort();
}

/** O que separa `.cursor/rules/` do que as fontes pedem. Não grava nada. */
export function compare(root) {
  const source = path.join(root, SOURCE_DIR);
  const target = path.join(root, TARGET_DIR);
  // Sem a pasta das fontes, todo `.mdc` gerado pareceria órfão e seria apagado.
  if (!existsSync(source)) throw new Error(`${SOURCE_DIR}/ não existe em ${root}`);
  const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

  const expected = new Map(
    list(source, ".md").map((file) => {
      const name = file.slice(0, -".md".length);
      return [`${name}.mdc`, renderMdc(name, parseRule(read(path.join(source, file)), `${SOURCE_DIR}/${file}`))];
    }),
  );
  const clash = HANDWRITTEN.find((file) => expected.has(file));
  if (clash) throw new Error(`${TARGET_DIR}/${clash} é escrito à mão e não pode ter fonte em ${SOURCE_DIR}/`);

  const result = { missing: [], outdated: [], orphans: [], unlisted: [], absent: [], expected };
  for (const [file, content] of expected) {
    const current = path.join(target, file);
    if (!existsSync(current)) result.missing.push(file);
    else if (read(current) !== content) result.outdated.push(file);
  }
  const present = list(target, ".mdc");
  for (const file of present) {
    if (expected.has(file) || HANDWRITTEN.includes(file)) continue;
    // O comentário tem de citar a rule de mesmo nome: cópia editada à mão não é apagada.
    const generated = read(path.join(target, file)).includes(`\n${MARKER}${file.slice(0, -".mdc".length)}.md\``);
    result[generated ? "orphans" : "unlisted"].push(file);
  }
  result.absent = HANDWRITTEN.filter((file) => !present.includes(file));
  return result;
}

/** Grava o que falta ou mudou e apaga só o que ele mesmo gerou. */
export function sync(root) {
  const result = compare(root);
  const target = path.join(root, TARGET_DIR);
  for (const file of [...result.missing, ...result.outdated]) {
    mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    writeFileSync(path.join(target, file), result.expected.get(file));
  }
  for (const file of result.orphans) rmSync(path.join(target, file));
  return result;
}

/** Uma linha por problema, com o que fazer. */
export function problems({ missing, outdated, orphans, unlisted, absent }) {
  const source = (file) => `${SOURCE_DIR}/${file.slice(0, -1)}`;
  const line = (files, text) => files.map((file) => `${TARGET_DIR}/${file}: ${text(file)}`);
  return [
    ...line(missing, (file) => `falta; a fonte é ${source(file)}`),
    ...line(outdated, (file) => `difere da fonte, ${source(file)}; edite lá, nunca aqui`),
    ...line(orphans, (file) => `gerado, mas ${source(file)} não existe`),
    ...line(unlisted, () => "escrito à mão e fora das exceções; crie a rule em .claude/rules/"),
    ...line(absent, () => "está nas exceções de scripts/rules-sync.mjs e não existe"),
  ];
}

function main(args) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let check = false;
  // Argumento errado não pode virar gravação: `--chek` é erro, não `sync`.
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--check") check = true;
    else if (args[i] === "--root" && args[i + 1]) root = path.resolve(args[++i]);
    else throw new Error(`argumento desconhecido ou incompleto: ${args[i]}`);
  }
  const result = check ? compare(root) : sync(root);
  // Depois do sync, só sobra o que ele não resolve sozinho.
  const left = problems(check ? result : { ...result, missing: [], outdated: [], orphans: [] });
  if (!check) {
    const written = result.missing.length + result.outdated.length;
    console.log(`rules:sync: ${written} gravado(s), ${result.orphans.length} apagado(s), ${result.expected.size} rules.`);
  }
  if (left.length > 0) {
    console.error([...left, check ? "rules:check reprovou: rode `npm run rules:sync`." : ""].join("\n").trimEnd());
    process.exitCode = 1;
  } else if (check) console.log(`rules:check: ${result.expected.size} rules em dia.`);
}

/** Mesmo arquivo, também quando o caminho passa por junção ou link simbólico. */
const sameFile = (a, b) => {
  const [left, right] = [a, b].map((file) => realpathSync(file));
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
};

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`rules-sync: ${error.message}`);
    process.exitCode = 1;
  }
}
