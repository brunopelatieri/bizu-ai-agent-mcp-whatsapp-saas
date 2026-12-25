import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUDGET_FILE,
  formatReport,
  globToRegExp,
  listFiles,
  loadBudget,
  matchesGlob,
  measureBytes,
  readFrontmatter,
  run,
} from "../../../scripts/context-budget.mjs";

/** O medidor de contexto, em árvores de exemplo numa pasta temporária (cada uma um repositório). */

const repository = path.resolve(import.meta.dirname, "../../..");
const script = path.join(repository, "scripts", "context-budget.mjs");
// Os tetos dos testes são os do repositório: chave nova ou mudada lá aparece aqui.
const budget = JSON.parse(readFileSync(path.join(repository, BUDGET_FILE), "utf8"));

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "context-budget-"));
  git("init", "-q");
});

afterEach(() => rm(root, { recursive: true, force: true }));

function git(...args: string[]) {
  execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: root, stdio: "pipe" });
}

async function tree(files: Record<string, string>, orcamento: object = budget) {
  for (const [file, content] of Object.entries({
    // Entrada do fixo nos tetos do repositório: sem ela o medidor acusa erro.
    "CLAUDE.md": "",
    [BUDGET_FILE]: JSON.stringify(orcamento),
    ...files,
  })) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

/** Uma rule com os `paths:` dados, do jeito que o repositório as escreve. */
function rule(paths: string[], body = "- Não quebrar.\n") {
  const list = paths.map((entry) => `  - "${entry}"`).join("\n");
  return paths.length ? `---\npaths:\n${list}\n---\n\n${body}` : body;
}

function limit(id: string, result = run(root)) {
  const found = result.limits.find((entry) => entry.id === id);
  if (!found) throw new Error(`sem o teto ${id}`);
  return found;
}

const targets = (id: string) => limit(id).violations.map((violation) => violation.target);

describe("régua", () => {
  it("conta o mesmo arquivo com CRLF e com LF", async () => {
    const lf = "# Título\n\nAção e verificação.\n";
    const crlf = lf.replaceAll("\n", "\r\n");
    expect(measureBytes(crlf)).toBe(Buffer.byteLength(lf));

    await tree({ "CLAUDE.md": crlf });
    expect(run(root).measurement.fixed.total).toBe(Buffer.byteLength(lf));
  });

  it("separa o frontmatter do corpo, também com CRLF", () => {
    const { data, body } = readFrontmatter('---\r\npaths:\r\n  - "src/**"\r\n---\r\ncorpo\r\n');
    expect(data.paths).toEqual(["src/**"]);
    expect(body).toBe("corpo\n");
  });

  it.each([">", ">-", "|"])("mede por inteiro a descrição em bloco `%s`", (indicator) => {
    const { data } = readFrontmatter(
      `---\nname: x\ndescription: ${indicator}\n  primeira linha\n  - segunda\nmodel: y\n---\n`,
    );
    expect(data.description).toBe("primeira linha - segunda");
    expect(data.model).toBe("y");
  });

  it("junta o valor que continua na linha recuada", () => {
    const { data } = readFrontmatter('---\ndescription: "primeira\n  segunda"\n---\n');
    expect(data.description).toBe("primeira segunda");
  });

  it("descarta o comentário do YAML depois de um valor entre aspas", () => {
    const { data } = readFrontmatter('---\npaths:\n  # rotas\n  - "src/api/**" # API\n---\n');
    expect(data.paths).toEqual(["src/api/**"]);
  });
});

describe("bloco fixo", () => {
  it("segue o import do import a partir do CLAUDE.md", async () => {
    const files = {
      "CLAUDE.md": "@docs/context/INDEX.md\n",
      "docs/context/INDEX.md": "Regras em @extra.md.\n",
      "docs/context/extra.md": "fim\n",
    };
    await tree(files);
    const { fixed } = run(root).measurement;
    expect(fixed.files.map((entry) => entry.file)).toEqual(Object.keys(files));
    expect(fixed.total).toBe(measureBytes(Object.values(files).join("")));
  });

  it("para no quarto salto, não repete ciclo e ignora `@` em código e `.env*`", async () => {
    await tree({
      "CLAUDE.md": "@a.md @.env.example `@codigo.md`\n```\n@bloco.md\n```\n",
      "a.md": "@b.md @CLAUDE.md\n",
      "b.md": "@c.md\n",
      "c.md": "@d.md\n",
      "d.md": "@quinto.md\n",
      "quinto.md": "fora\n",
      "codigo.md": "fora\n",
      "bloco.md": "fora\n",
      ".env.example": "SEGREDO=1\n",
    });
    const names = run(root).measurement.fixed.files.map((entry) => entry.file);
    expect(names).toEqual(["CLAUDE.md", "a.md", "b.md", "c.md", "d.md"]);
  });

  it("recusa entrada do fixo que não existe", async () => {
    await tree({}, { ...budget, fixo: { ...budget.fixo, arquivos: ["AGENTS.md"] } });
    expect(() => run(root)).toThrow("o Git ignora: AGENTS.md");
  });

  it("soma a rule sem `paths:` e o nome e a descrição das skills, e acusa T2", async () => {
    await tree({
      ".claude/rules/solta.md": rule([], "vale sempre\n"),
      ".claude/skills/minha/SKILL.md": "---\nname: minha\ndescription: Faz algo.\n---\ncorpo\n",
    });
    const { fixed } = run(root).measurement;
    expect(fixed.skills).toBe("minha".length + "Faz algo.".length);
    expect(fixed.total).toBe(measureBytes("vale sempre\n") + fixed.skills);
    expect(limit("T2")).toMatchObject({ mode: "falha" });
    expect(targets("T2")).toEqual([".claude/rules/solta.md"]);
  });
});

describe("índice", () => {
  it("acusa a linha de tabela com 201 bytes e diz qual é", async () => {
    const row = (size: number) => `| ${"a".repeat(size - 4)} |`;
    await tree({
      "docs/context/INDEX.md": `| Tarefa |\n|---|\n${row(200)}\n${row(201)}\n`,
    });
    expect(limit("T3").violations).toEqual([
      { target: "docs/context/INDEX.md:4", value: 201, ceiling: 200, excess: 1 },
    ]);
  });

  it("acusa destino que não existe e resolve a pasta citada no parágrafo", async () => {
    await tree({
      "docs/context/INDEX.md": [
        "| `core.md`, `docs/specs/<feature>/spec.md` |",
        "| `sumiu.md` |",
        "",
        "Consulta, em `tech/`: `01.md`,",
        "`02.md`.",
        "",
        "Fora do parágrafo: `01.md`.",
      ].join("\n"),
      "docs/context/core.md": "x",
      "docs/context/tech/01.md": "x",
      "docs/context/tech/02.md": "x",
    });
    expect(targets("T8")).toEqual([
      "docs/context/INDEX.md:2 -> sumiu.md",
      "docs/context/INDEX.md:7 -> 01.md",
    ]);
  });

  it("conta caminho de código que não é um .md", async () => {
    await tree({
      "docs/context/INDEX.md": "| `src/lib/a.ts` e `src/lib/b/README.md` |\n",
      "src/lib/b/README.md": "x",
    });
    expect(targets("T9")).toEqual(["docs/context/INDEX.md:1 src/lib/a.ts"]);
  });
});

describe("glob", () => {
  it("`pasta/**` casa com arquivo dois níveis abaixo", () => {
    expect(matchesGlob("pasta/um/dois/arquivo.ts", "pasta/**")).toBe(true);
    expect(matchesGlob("outra/arquivo.ts", "pasta/**")).toBe(false);
    expect(matchesGlob("pasta/um/arquivo.ts", "pasta/*.ts")).toBe(false);
    expect(matchesGlob("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("src/site-x.tsx", "src/site-*.{ts,tsx}")).toBe(true);
  });

  it("recusa sintaxe que o medidor não cobre", () => {
    expect(() => globToRegExp("src/file?.ts")).toThrow("não suportada");
    expect(() => globToRegExp("src/[id].ts")).toThrow("não suportada");
  });

  it("casa como o `path.matchesGlob` do Node, em cada rule e arquivo do repositório", () => {
    const files = listFiles(repository);
    const globs = run(repository).measurement.rules.flatMap((entry) => entry.paths);
    expect(globs.length).toBeGreaterThan(0);
    const differences = [...new Set(globs)].flatMap((glob) => {
      // Quem casa começa pela parte literal do glob: só esses arquivos podem divergir.
      const literal = glob.split(/[*{]/)[0] ?? "";
      const folder = literal.slice(0, literal.lastIndexOf("/") + 1);
      const regex = globToRegExp(glob);
      return files
        .filter((file) => file.startsWith(folder))
        .filter((file) => regex.test(file) !== path.posix.matchesGlob(file, glob))
        .map((file) => `${glob} x ${file}`);
    });
    expect(differences).toEqual([]);
  });

  it("soma a carga de duas rules que casam com o mesmo arquivo", async () => {
    const first = rule(["src/**"], `- ${"a".repeat(5000)}\n`);
    const second = rule(["src/api/*.ts"], `- ${"b".repeat(5000)}\n`);
    await tree({
      ".claude/rules/um.md": first,
      ".claude/rules/dois.md": second,
      "src/api/x.ts": "",
    });
    expect(limit("T6").violations).toMatchObject([
      { target: "src/api/x.ts", value: measureBytes(first + second) },
    ]);
  });

  it("acusa a entrada de `paths:` sem arquivo", async () => {
    await tree({ ".claude/rules/um.md": rule(["src/**", "nada/**"]), "src/a.ts": "" });
    expect(targets("T7")).toEqual(["um: nada/**"]);
  });

  it("não conta o arquivo apagado do disco e ainda rastreado", async () => {
    await tree({ ".claude/rules/um.md": rule(["src/a.ts"]), "src/a.ts": "" });
    git("add", "-A");
    expect(targets("T7")).toEqual([]);

    await rm(path.join(root, "src/a.ts"));
    expect(listFiles(root)).not.toContain("src/a.ts");
    expect(targets("T7")).toEqual(["um: src/a.ts"]);
  });

  it("acusa arquivo com duas rules de domínio, mas não quando uma é de camada", async () => {
    const files = {
      ".claude/rules/auth.md": rule(["src/**"]),
      ".claude/rules/inbox.md": rule(["src/**"]),
      "src/a.ts": "",
    };
    await tree(files, { ...budget, camadas: [] });
    expect(targets("T18")).toEqual(["src/a.ts (auth + inbox)"]);

    await tree(files, { ...budget, camadas: ["inbox"] });
    expect(targets("T18")).toEqual([]);
  });
});

describe("sob demanda", () => {
  it("pede o mapa só do arquivo grande que não o tem", async () => {
    const sized = (head: string) => head + "a".repeat(30001 - head.length);
    await tree({
      "docs/context/sem.md": sized("# Sem\n"),
      "docs/context/com.md": sized("# Com\n\n## Mapa do arquivo\n"),
    });
    expect(targets("T10")).toEqual(["docs/context/sem.md (30001)"]);
  });
});

describe("tetos", () => {
  const check = () => spawnSync(process.execPath, [script, "--check", "--root", root]);

  it("relata o estouro em `aviso` e sai com 0; em `falha`, sai com 1", async () => {
    const files = { "CLAUDE.md": "a".repeat(13000) };
    await tree(files, { ...budget, fixo: { ...budget.fixo, modo: "aviso" } });
    const warned = check();
    expect(warned.status).toBe(0);
    expect(String(warned.stdout)).toContain("bloco fixo: 13.000, teto 12.000, excesso 1.000");

    await tree(files, { ...budget, fixo: { ...budget.fixo, modo: "falha" } });
    const failed = check();
    expect(failed.status).toBe(1);
    expect(String(failed.stderr)).toContain("context:check reprovou: T1");
  });

  it("recusa chave sem `motivo`, chave desconhecida e chave que falta", async () => {
    const { motivo: _motivo, ...withoutReason } = budget.status;
    await tree({}, { ...budget, status: withoutReason });
    expect(() => loadBudget(root)).toThrow("`status` sem `motivo`");

    await tree({}, { ...budget, tetoNovo: budget.status });
    expect(() => loadBudget(root)).toThrow("chave desconhecida: tetoNovo");

    await tree({}, { ...budget, status: undefined });
    expect(() => loadBudget(root)).toThrow("falta a chave `status`");

    const broken = check();
    expect(broken.status).toBe(1);
    expect(String(broken.stderr)).toContain("falta a chave `status`");
  });

  it("roda, e reprova, quando chamado por uma junção ou link simbólico", async () => {
    await tree(
      { "CLAUDE.md": "a".repeat(13000) },
      { ...budget, fixo: { ...budget.fixo, modo: "falha" } },
    );
    // Cópia na pasta temporária: a limpeza nunca passa perto de `scripts/` do repositório.
    await mkdir(path.join(root, "real"));
    await copyFile(script, path.join(root, "real", "context-budget.mjs"));
    await symlink(path.join(root, "real"), path.join(root, "atalho"), "junction");

    const linked = path.join(root, "atalho", "context-budget.mjs");
    const result = spawnSync(process.execPath, [linked, "--check", "--root", root]);
    expect(result.status).toBe(1);
    expect(String(result.stderr)).toContain("context:check reprovou: T1");
  });

  it("passa na árvore real do repositório", () => {
    const result = run(repository);
    expect(result.failed.map((entry) => entry.id), formatReport(result)).toEqual([]);
  });
});
