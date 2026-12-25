#!/usr/bin/env node
// Mede o que os agentes de código carregam do repositório e compara com os tetos de
// `docs/context/orcamento.json`. A unidade é o byte UTF-8 com fim de linha LF.
//
//   npm run context:budget   relatório (sai com 0)
//   npm run context:check    o mesmo, e sai com 1 se um teto em modo `falha` estourar
//   --json                   a medição em JSON
//   --root <pasta>           mede outra árvore (precisa ser um repositório Git)
//
// Só lê o que o Git lista (versionado ou novo e não ignorado), sem rede. De `.env*` usa o nome
// no casamento de glob e nunca abre o conteúdo.
// Desenho: docs/specs/otimizacao-contexto/spec-orcamento.md.

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUDGET_FILE = "docs/context/orcamento.json";
const INDEX = "docs/context/INDEX.md";
const STATUS = "docs/context/status.md";
const IMPORT_DEPTH = 4;
const SHOWN_WARNINGS = 5;

/** Chave no `orcamento.json`, número na spec, o que se mede e campos além de `teto`, `modo` e `motivo`. */
export const LIMITS = {
  fixo: ["T1", "bytes sempre carregados", "arquivos"],
  ruleSemPaths: ["T2", "bytes de rules sem `paths:`"],
  indexLinha: ["T3", "bytes da linha de tabela do INDEX.md"],
  skillDescricao: ["T4", "bytes da descrição de skill"],
  ruleCorpo: ["T5", "bytes do corpo da rule"],
  cargaPorArquivo: ["T6", "bytes de rules ao abrir o arquivo"],
  globSemArquivo: ["T7", "entradas de `paths:` sem arquivo"],
  indexDestino: ["T8", "destinos do INDEX.md que não existem"],
  indexCaminhoDeCodigo: ["T9", "caminhos de código no INDEX.md"],
  semMapa: ["T10", "arquivos grandes sem \"Mapa do arquivo\"", "limiteBytes"],
  status: ["T11", "bytes do status.md"],
  partilha: ["T12", "partilha do fixo, em bytes"],
  skillCorpo: ["T13", "bytes do corpo da skill"],
  ruleItem: ["T14", "bytes do item de rule"],
  rulePaths: ["T15", "entradas em `paths:` da rule"],
  arquivoGrande: ["T16", "arquivos de contexto grandes demais", "limiteBytes"],
  cursorSempre: ["T17", "bytes de rules do Cursor com `alwaysApply`"],
  ruleDeDominio: ["T18", "arquivos com mais de uma rule de domínio"],
};

/** Bytes UTF-8 do texto como o Git o guarda: CRLF conta como LF. */
export function measureBytes(text) {
  return Buffer.byteLength(text.replace(/\r\n/g, "\n"));
}

/** Tira as aspas e, depois delas, o comentário do YAML. */
function unquote(value) {
  return value.trim().replace(/^(["'])(.*?)\1(?:\s+#.*)?$/, "$2");
}

/** Divide nas vírgulas, sem cortar dentro de `{a,b}`. */
function splitList(value) {
  return value.split(/,(?![^{}]*\})/).map(unquote).filter(Boolean);
}

/** Frontmatter simples (`chave: valor`, listas e valor em várias linhas) e o corpo, já em LF. */
export function readFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return { data: {}, body: normalized };
  const data = {};
  let key;
  // Em valor de bloco (`>` ou `|`), toda linha recuada é texto, até a com `-` ou `#`.
  let block = false;
  for (const line of match[1].split("\n")) {
    const item = !block && /^\s*-\s+(.*)$/.exec(line);
    const pair = /^([\w-]+):\s*(.*)$/.exec(line);
    if (item && key) {
      data[key] = [...(Array.isArray(data[key]) ? data[key] : []), unquote(item[1])];
    } else if (pair) {
      key = pair[1];
      block = /^[|>][+-]?$/.test(pair[2].trim());
      data[key] = block ? "" : unquote(pair[2]);
    } else if (typeof data[key] === "string" && /^\s+\S/.test(line) && (block || !/^\s+#/.test(line))) {
      data[key] = unquote(`${data[key]} ${line.trim()}`);
    }
  }
  return { data, body: normalized.slice(match[0].length) };
}

/** `paths:` como lista, venha ele em lista, em `[a, b]` ou em `a, b`. */
function pathList(value) {
  if (Array.isArray(value)) return value;
  return splitList((value ?? "").replace(/^\[(.*)\]$/, "$1"));
}

function expandBraces(glob) {
  const match = /\{([^{}]*)\}/.exec(glob);
  if (!match) return [glob];
  return match[1]
    .split(",")
    .flatMap((option) => expandBraces(glob.replace(match[0], () => option)));
}

/** Cobre `**`, `*`, `{a,b}` e nome literal. O resto é erro, não suposição. */
export function globToRegExp(glob) {
  const alternatives = expandBraces(glob).map((pattern) => {
    if (/[?[\]{}()!\\]/.test(pattern)) throw new Error(`glob com sintaxe não suportada: ${glob}`);
    return pattern
      .split(/(\*\*\/|\*\*|\*)/)
      .map((part) => {
        if (part === "**/") return "(?:[^/]*/)*";
        if (part === "**") return ".*";
        if (part === "*") return "[^/]*";
        return part.replace(/[.+^$|]/g, "\\$&");
      })
      .join("");
  });
  return new RegExp(`^(?:${alternatives.join("|")})$`);
}

export function matchesGlob(file, glob) {
  return globToRegExp(glob).test(file);
}

/** Arquivos da árvore, do jeito que o Git os vê, menos os apagados do disco. */
export function listFiles(root) {
  const output = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return [...new Set(output.split("\0"))]
    .filter(Boolean)
    .filter((file) => statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile())
    .sort();
}

/** `.env*` entra na lista pelo nome, mas o conteúdo nunca é aberto. */
const isEnvFile = (file) => path.posix.basename(file).startsWith(".env");

/** Os pontos de entrada e o que eles importam com `@`, até quatro saltos. */
export function expandImports(entries, files, read) {
  const found = new Set();
  const readable = (file) => files.has(file) && !isEnvFile(file);
  let level = entries.filter(readable);
  for (let hop = 0; hop <= IMPORT_DEPTH && level.length > 0; hop += 1) {
    const next = [];
    for (const file of level) {
      if (found.has(file)) continue;
      found.add(file);
      // Dentro de bloco ou trecho de código o `@` não é import.
      const prose = read(file).replace(/```[\s\S]*?```|`[^`\n]*`/g, " ");
      for (const [, target] of prose.matchAll(/(?:^|\s)@([^\s]+)/g)) {
        const clean = target.replace(/[.,;:)]+$/, "");
        const resolved = path.posix.join(path.posix.dirname(file), clean);
        if (readable(resolved)) next.push(resolved);
      }
    }
    level = next;
  }
  return [...found];
}

/** Itens de lista do corpo, cada um com as linhas de continuação recuadas. */
function listItems(body) {
  const items = [];
  let current = null;
  for (const line of body.split("\n")) {
    if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      current = { lines: [line] };
      items.push(current);
    } else if (current && /^\s+\S/.test(line)) {
      current.lines.push(line);
    } else {
      current = null;
    }
  }
  return items.map((item) => item.lines.join("\n"));
}

function measureIndex(text, files) {
  const lines = text.split("\n");
  const rows = [];
  const missing = [];
  const codePaths = [];
  // "Consulta, em `tech/`: `01.md`": a pasta citada vale como base até o fim do parágrafo.
  // Linha de tabela só enxerga as pastas citadas nela.
  let folders = [];
  lines.forEach((line, position) => {
    const number = position + 1;
    const header = /^\|[\s:|-]+\|$/.test(lines[position + 1] ?? "");
    if (line.startsWith("|") && !header && !/^\|[\s:|-]+\|$/.test(line)) {
      rows.push({ line: number, bytes: measureBytes(line) });
    }
    if (line.startsWith("|") || !line.trim()) folders = [];
    folders.push(...[...line.matchAll(/`([\w./-]+\/)`/g)].map((found) => found[1]));
    for (const [, token] of line.matchAll(/`([^`]+)`/g)) {
      if (token.startsWith("src/") && !token.endsWith(".md")) codePaths.push({ line: number, path: token });
      if (!/^[\w./-]+\.md$/.test(token)) continue;
      const bases = ["docs/context/", "", ...folders.map((folder) => `docs/context/${folder}`)];
      if (!bases.some((base) => files.has(base + token))) missing.push({ line: number, path: token });
    }
  });
  return { bytes: measureBytes(text), rows, missing, codePaths };
}

/** A medição de uma árvore. `budget` traz o que muda a conta: entradas do fixo, camadas e cortes. */
export function measure(root, budget) {
  const files = listFiles(root);
  const known = new Set(files);
  // Entrada que não existe daria um fixo vazio e um teto cumprido sem nada medido.
  const absent = budget.fixo.arquivos.filter((file) => !known.has(file));
  if (absent.length > 0) {
    throw new Error(
      `${BUDGET_FILE}: \`fixo.arquivos\` cita arquivo que não existe ou que o Git ignora: ${absent.join(", ")}`,
    );
  }
  const read = (file) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
  const sized = (file) => ({ file, bytes: measureBytes(read(file)) });
  const under = (pattern) => files.filter((file) => matchesGlob(file, pattern));

  const rules = under(".claude/rules/**/*.md").map((file) => {
    const { data, body } = readFrontmatter(read(file));
    const paths = pathList(data.paths);
    const items = listItems(body).map(measureBytes);
    return {
      ...sized(file),
      name: path.posix.basename(file, ".md"),
      body: measureBytes(body),
      paths,
      largestItem: Math.max(0, ...items),
      matchers: paths.map((glob) => ({ glob, regex: globToRegExp(glob) })),
    };
  });
  const scoped = rules.filter((rule) => rule.paths.length > 0);
  const unscoped = rules.filter((rule) => rule.paths.length === 0);

  const skills = under(".claude/skills/*/SKILL.md").map((file) => {
    const { data, body } = readFrontmatter(read(file));
    const name = data.name || path.posix.basename(path.posix.dirname(file));
    const description = measureBytes(data.description ?? "");
    return { file, name, description, listed: measureBytes(name) + description, body: measureBytes(body) };
  });

  const sum = (list, value) => list.reduce((total, item) => total + value(item), 0);
  const entries = expandImports(budget.fixo.arquivos, known, read).map(sized);
  const skillsBytes = sum(skills, (skill) => skill.listed);
  const fixed = {
    files: entries,
    unscopedRules: unscoped.map(({ file, bytes }) => ({ file, bytes })),
    skills: skillsBytes,
    total: sum(entries, (e) => e.bytes) + sum(unscoped, (r) => r.bytes) + skillsBytes,
  };

  const combos = new Map();
  const load = [];
  const owners = [];
  for (const file of files) {
    const hit = scoped.filter((rule) => rule.matchers.some(({ regex }) => regex.test(file)));
    if (hit.length === 0) continue;
    const names = hit.map((rule) => rule.name);
    const bytes = sum(hit, (rule) => rule.bytes);
    load.push({ file, rules: names, bytes });
    const key = names.join(" + ");
    const combo = combos.get(key) ?? { rules: key, bytes, files: 0, example: file };
    combos.set(key, { ...combo, files: combo.files + 1 });
    const domain = names.filter((name) => !budget.camadas.includes(name));
    if (domain.length > 1) owners.push({ file, rules: domain });
  }

  const deadGlobs = scoped.flatMap((rule) =>
    rule.matchers
      .filter(({ regex }) => !files.some((file) => regex.test(file)))
      .map(({ glob }) => ({ rule: rule.name, glob })),
  );

  const context = under("docs/context/**/*.md").map(sized);
  const bySize = [...context].sort((a, b) => b.bytes - a.bytes);
  const noMap = bySize.filter(
    (doc) =>
      doc.bytes > budget.semMapa.limiteBytes &&
      !/^#{2,3} Mapa do arquivo\s*$/m.test(read(doc.file)),
  );

  const cursor = under(".cursor/rules/**/*.mdc")
    .filter((file) => readFrontmatter(read(file)).data.alwaysApply === "true")
    .map(sized);

  return {
    fileCount: files.length,
    srcCount: files.filter((file) => file.startsWith("src/")).length,
    srcWithRule: load.filter((item) => item.file.startsWith("src/")).length,
    fixed,
    rules: rules.map(({ matchers, ...rule }) => rule),
    skills,
    load: load.sort((a, b) => b.bytes - a.bytes),
    combos: [...combos.values()].sort((a, b) => b.bytes - a.bytes),
    deadGlobs,
    multiDomain: owners,
    index: known.has(INDEX) ? measureIndex(read(INDEX), known) : { bytes: 0, rows: [], missing: [], codePaths: [] },
    context: { count: context.length, total: sum(context, (doc) => doc.bytes), files: bySize },
    status: known.has(STATUS) ? sized(STATUS).bytes : 0,
    noMap,
    large: bySize.filter((doc) => doc.bytes > budget.arquivoGrande.limiteBytes),
    cursor: { files: cursor, total: sum(cursor, (rule) => rule.bytes) },
  };
}

/** Lê e confere o `orcamento.json`: chave que falta, sobra ou vem sem `motivo` é erro. */
export function loadBudget(root) {
  const budget = JSON.parse(readFileSync(path.join(root, BUDGET_FILE), "utf8"));
  const fail = (message) => {
    throw new Error(`${BUDGET_FILE}: ${message}`);
  };
  const general = ["bytesPorToken", "camadas"];
  for (const key of Object.keys(budget)) {
    if (!(key in LIMITS) && !general.includes(key)) fail(`chave desconhecida: ${key}`);
  }
  if (!(budget.bytesPorToken > 0)) fail("`bytesPorToken` precisa ser um número maior que zero");
  if (!Array.isArray(budget.camadas)) fail("`camadas` precisa ser uma lista");
  for (const [key, [, , extra]] of Object.entries(LIMITS)) {
    const entry = budget[key] ?? fail(`falta a chave \`${key}\``);
    const fields = ["teto", "modo", "motivo", ...(extra ? [extra] : [])];
    const unknown = Object.keys(entry).filter((field) => !fields.includes(field));
    if (unknown.length > 0) fail(`campo desconhecido em \`${key}\`: ${unknown.join(", ")}`);
    if (typeof entry.motivo !== "string" || !entry.motivo.trim()) fail(`\`${key}\` sem \`motivo\``);
    if (entry.modo !== "aviso" && entry.modo !== "falha") fail(`\`${key}\`: \`modo\` é aviso ou falha`);
    const ceilings = key === "partilha" ? Object.values(entry.teto ?? {}) : [entry.teto];
    if (ceilings.length === 0 || !ceilings.every(Number.isFinite)) fail(`\`${key}\`: \`teto\` inválido`);
    if (extra === "limiteBytes" && !Number.isFinite(entry.limiteBytes)) fail(`\`${key}\` sem \`limiteBytes\``);
    if (extra === "arquivos" && !Array.isArray(entry.arquivos)) fail(`\`${key}\` sem \`arquivos\``);
  }
  return budget;
}

/** Cada teto com o valor de hoje e o que passa dele. */
export function evaluate(budget, m) {
  // Medida de um valor por alvo: estoura o alvo que passa do teto.
  const each = (key, list) => {
    const ceiling = budget[key].teto;
    const over = list.filter((item) => item.value > ceiling);
    return {
      current: Math.max(0, ...list.map((item) => item.value)),
      violations: over
        .sort((a, b) => b.value - a.value)
        .map((item) => ({ ...item, ceiling, excess: item.value - ceiling })),
    };
  };
  // Medida de contagem: o teto é quantos casos se toleram.
  const count = (key, targets) => {
    const ceiling = budget[key].teto;
    const excess = targets.length - ceiling;
    const violations = excess > 0 ? targets.map((target) => ({ target, ceiling, excess })) : [];
    return { current: targets.length, violations };
  };
  const one = (key, target, value) => each(key, [{ target, value }]);

  const share = budget.partilha.teto;
  const parts = Object.entries(share).map(([target, ceiling]) => {
    const value =
      target === "skills" ? m.fixed.skills : (m.fixed.files.find((f) => f.file === target)?.bytes ?? 0);
    return { target, value, ceiling, excess: value - ceiling };
  });

  const results = {
    fixo: one("fixo", "bloco fixo", m.fixed.total),
    ruleSemPaths: each("ruleSemPaths", m.fixed.unscopedRules.map((r) => ({ target: r.file, value: r.bytes }))),
    indexLinha: each("indexLinha", m.index.rows.map((r) => ({ target: `${INDEX}:${r.line}`, value: r.bytes }))),
    skillDescricao: each("skillDescricao", m.skills.map((s) => ({ target: s.file, value: s.description }))),
    ruleCorpo: each("ruleCorpo", m.rules.map((r) => ({ target: r.file, value: r.body }))),
    cargaPorArquivo: each("cargaPorArquivo", m.load.map((l) => ({ target: l.file, value: l.bytes }))),
    globSemArquivo: count("globSemArquivo", m.deadGlobs.map((d) => `${d.rule}: ${d.glob}`)),
    indexDestino: count("indexDestino", m.index.missing.map((t) => `${INDEX}:${t.line} -> ${t.path}`)),
    indexCaminhoDeCodigo: count("indexCaminhoDeCodigo", m.index.codePaths.map((t) => `${INDEX}:${t.line} ${t.path}`)),
    semMapa: count("semMapa", m.noMap.map((d) => `${d.file} (${d.bytes})`)),
    status: one("status", STATUS, m.status),
    partilha: { current: parts.map((p) => p.value), violations: parts.filter((p) => p.excess > 0) },
    skillCorpo: each("skillCorpo", m.skills.map((s) => ({ target: s.file, value: s.body }))),
    ruleItem: each("ruleItem", m.rules.map((r) => ({ target: r.file, value: r.largestItem }))),
    rulePaths: each("rulePaths", m.rules.map((r) => ({ target: r.file, value: r.paths.length }))),
    arquivoGrande: count("arquivoGrande", m.large.map((d) => `${d.file} (${d.bytes})`)),
    cursorSempre: one("cursorSempre", ".cursor/rules (alwaysApply)", m.cursor.total),
    ruleDeDominio: count("ruleDeDominio", m.multiDomain.map((d) => `${d.file} (${d.rules.join(" + ")})`)),
  };

  return Object.entries(LIMITS).map(([key, [id, label]]) => ({
    id,
    key,
    label,
    mode: budget[key].modo,
    ceiling: budget[key].teto,
    ...results[key],
  }));
}

export function run(root) {
  const budget = loadBudget(root);
  const measurement = measure(root, budget);
  const limits = evaluate(budget, measurement);
  const failed = limits.filter((l) => l.mode === "falha" && l.violations.length > 0);
  return { bytesPorToken: budget.bytesPorToken, measurement, limits, failed };
}

const num = (value) => value.toLocaleString("pt-BR");

/** Mediana de uma lista já em ordem. */
const median = (sorted) => {
  const middle = sorted.length / 2;
  return ((sorted[Math.ceil(middle) - 1] ?? 0) + (sorted[Math.floor(middle)] ?? 0)) / 2;
};

export function formatReport({ bytesPorToken, measurement: m, limits }) {
  const size = (bytes) => `${num(bytes)} bytes (~${num(Math.round(bytes / bytesPorToken))} tokens)`;
  const out = [];
  const section = (title, lines) => out.push("", title, ...lines.map((line) => `  ${line}`));

  section("Fixo (toda sessão)", [
    ...m.fixed.files.map((f) => `${f.file}: ${size(f.bytes)}`),
    ...m.fixed.unscopedRules.map((r) => `${r.file} (sem paths): ${size(r.bytes)}`),
    `nome e descrição de ${m.skills.length} skills: ${size(m.fixed.skills)}`,
    `total: ${size(m.fixed.total)}`,
  ]);
  section("Rules (arquivo | corpo | entradas em paths | maior item)", [
    ...[...m.rules]
      .sort((a, b) => b.bytes - a.bytes)
      .map((r) => `${r.name}: ${num(r.bytes)} | ${num(r.body)} | ${r.paths.length} | ${num(r.largestItem)}`),
    `total: ${size(m.rules.reduce((total, r) => total + r.bytes, 0))}`,
  ]);
  const above = (bytes) => m.load.filter((l) => l.bytes > bytes).length;
  section("Carga de rules por arquivo: dez maiores combinações", [
    ...m.combos.slice(0, 10).map((c) => `${size(c.bytes)} | ${c.files} arq. | ${c.rules} | ${c.example}`),
    `arquivos: ${num(m.fileCount)}; em src/: ${m.srcCount}, com rule: ${m.srcWithRule}`,
    `acima de 9.000: ${above(9000)}; de 8.000: ${above(8000)}; de 4.000: ${above(4000)}`,
  ]);
  const rows = m.index.rows.map((r) => r.bytes).sort((a, b) => a - b);
  section("Índice", [
    `${INDEX}: ${size(m.index.bytes)}; ${rows.length} linhas de tabela, mediana ${num(median(rows))}`,
  ]);
  section("Sob demanda (docs/context)", [
    `${m.context.count} arquivos: ${size(m.context.total)}`,
    ...m.context.files.slice(0, 5).map((d) => `${d.file}: ${size(d.bytes)}`),
  ]);
  section("Só no Cursor, sempre carregado", [
    ...m.cursor.files.map((r) => `${r.file}: ${size(r.bytes)}`),
    `total: ${size(m.cursor.total)}`,
  ]);
  section(
    "Tetos",
    limits.map((l) => {
      const ceiling = typeof l.ceiling === "object" ? Object.values(l.ceiling) : [l.ceiling];
      const current = Array.isArray(l.current) ? l.current : [l.current];
      const state = l.violations.length === 0 ? "ok    " : l.mode === "falha" ? "FALHA " : "aviso ";
      return `${state}${l.id.padEnd(3)} ${l.key} [${l.mode}]: ${current.map(num).join(" / ")} | teto ${ceiling.map(num).join(" / ")} | ${l.label}`;
    }),
  );

  for (const l of limits.filter((limit) => limit.violations.length > 0)) {
    // O que reprova sai inteiro; o aviso, resumido.
    const shown = l.mode === "falha" ? l.violations : l.violations.slice(0, SHOWN_WARNINGS);
    const lines = shown.map((v) =>
      v.value === undefined
        ? v.target
        : `${v.target}: ${num(v.value)}, teto ${num(v.ceiling)}, excesso ${num(v.excess)}`,
    );
    const rest = l.violations.length - shown.length;
    if (rest > 0) lines.push(`... e mais ${rest} (--json mostra todos)`);
    // Teto de contagem não tem valor por alvo: o teto e o excesso vão no título.
    const [first] = l.violations;
    const total = first.value === undefined ? `teto ${first.ceiling}, excesso ${first.excess}` : "";
    const head = `${l.mode === "falha" ? "FALHA" : "Aviso"} ${l.id}: ${l.label}`;
    section(`${head} (${[l.violations.length, total].filter(Boolean).join("; ")})`, lines);
  }
  return out.join("\n").trimStart();
}

function main(args) {
  const rootFlag = args.indexOf("--root");
  if (rootFlag >= 0 && !args[rootFlag + 1]) throw new Error("--root pede uma pasta");
  const root =
    rootFlag >= 0
      ? path.resolve(args[rootFlag + 1])
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = run(root);
  console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : formatReport(result));
  if (args.includes("--check") && result.failed.length > 0) {
    console.error(`\ncontext:check reprovou: ${result.failed.map((l) => l.id).join(", ")}`);
    process.exitCode = 1;
  }
}

/**
 * Mesmo arquivo, também quando o caminho passa por junção ou link simbólico (o Node entrega o
 * módulo pelo caminho real) e sem depender da caixa da letra da unidade no Windows.
 */
const sameFile = (a, b) => {
  const [left, right] = [a, b].map((file) => realpathSync(file));
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
};

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`context-budget: ${error.message}`);
    process.exitCode = 1;
  }
}
