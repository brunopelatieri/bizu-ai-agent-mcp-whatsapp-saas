import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compare,
  HANDWRITTEN,
  parseRule,
  problems,
  renderMdc,
  SOURCE_DIR,
  sync,
  TARGET_DIR,
} from "../../../scripts/rules-sync.mjs";

/** O gerador das rules do Cursor, em árvores de exemplo numa pasta temporária. */

const repository = path.resolve(import.meta.dirname, "../../..");
const script = path.join(repository, "scripts", "rules-sync.mjs");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "rules-sync-"));
});

afterEach(() => rm(root, { recursive: true, force: true }));

const rule = (body = "- Não quebrar.\n", paths = ['"src/**"']) =>
  `---\ndescription: Um domínio\npaths:\n${paths.map((entry) => `  - ${entry}`).join("\n")}\n---\n\n${body}`;

async function write(files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

/** Uma árvore em dia: as duas exceções e a rule `um`, já gerada. */
async function synced(files: Record<string, string> = {}) {
  await write({
    ...Object.fromEntries(HANDWRITTEN.map((file) => [`${TARGET_DIR}/${file}`, "à mão\n"])),
    [`${SOURCE_DIR}/um.md`]: rule(),
    ...files,
  });
  sync(root);
}

const read = (file: string) => readFile(path.join(root, file), "utf8");
const cli = (...args: string[]) => spawnSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8" });
const pending = () => {
  const { expected: _expected, ...lists } = compare(root);
  return lists;
};
const clean = { missing: [], outdated: [], orphans: [], unlisted: [], absent: [] };

describe("geração", () => {
  it("escreve `description`, `globs` numa linha, `alwaysApply: false` e o corpo idêntico", () => {
    const body = "\n# Título\n\n- Ação com `código`.\n";
    const mdc = renderMdc("um", {
      description: "Um domínio",
      paths: ["src/**", "src/site-*.{ts,tsx}"],
      body,
    });
    expect(mdc).toBe(
      [
        "---",
        "description: Um domínio",
        "globs: src/**,src/site-*.ts,src/site-*.tsx",
        "alwaysApply: false",
        "---",
        "",
        "<!-- Gerado de `.claude/rules/um.md`: edite lá e rode `npm run rules:sync`. -->",
        body,
      ].join("\n"),
    );
  });

  it("grava com LF mesmo com a fonte em CRLF, e aceita rule em subpasta", async () => {
    await synced({ [`${SOURCE_DIR}/sub/dois.md`]: rule().replaceAll("\n", "\r\n") });
    const mdc = await read(`${TARGET_DIR}/sub/dois.mdc`);
    expect(mdc).not.toContain("\r");
    expect(mdc).toContain("`.claude/rules/sub/dois.md`");
    expect(pending()).toEqual(clean);
  });

  it.each([
    ["sem frontmatter", "# Título\n"],
    ["sem frontmatter", `\uFEFF${rule()}`],
    ["falta `description:`", '---\npaths:\n  - "src/**"\n---\n'],
    ["falta `paths:`", "---\ndescription: X\n---\n"],
    ["falta `paths:`", "---\ndescription: X\npaths:\n---\n"],
    ["linha não aceita", '---\ndescription: X\nglobs: a\npaths:\n  - "a"\n---\n'],
    ["linha não aceita", '---\ndescription: X\npaths:\n  - "a" "b"\n---\n'],
    ["linha não aceita", "---\ndescription: X\npaths:\n  - **/*.ts\n---\n"],
    ["entre aspas", '---\ndescription: Tema: claro\npaths:\n  - "a"\n---\n'],
    ["entre aspas", '---\ndescription: "Aspa solta\npaths:\n  - "a"\n---\n'],
    ["entre aspas", '---\ndescription: # só comentário\npaths:\n  - "a"\n---\n'],
    ["entre aspas", '---\ndescription: Tema:\npaths:\n  - "a"\n---\n'],
  ])("recusa a rule: %s", (message, text) => {
    expect(() => parseRule(text, "um.md")).toThrow(message);
  });

  it("recusa glob que quebraria a linha `globs:`", () => {
    expect(() => renderMdc("um", { description: "X", paths: ["a,b"], body: "" })).toThrow("o Cursor não lê");
  });
});

describe("conferência", () => {
  it("passa depois do sync, mesmo com o `.mdc` em CRLF", async () => {
    await synced();
    await write({ [`${TARGET_DIR}/um.mdc`]: (await read(`${TARGET_DIR}/um.mdc`)).replaceAll("\n", "\r\n") });
    expect(pending()).toEqual(clean);
  });

  it("reprova a rule editada só em `.claude/rules/`, e o sync resolve", async () => {
    await synced();
    await write({ [`${SOURCE_DIR}/um.md`]: rule("- Nunca quebrar.\n") });
    expect(pending()).toEqual({ ...clean, outdated: ["um.mdc"] });

    const failed = cli("--check");
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("difere da fonte, .claude/rules/um.md");
    expect(await read(`${TARGET_DIR}/um.mdc`)).toContain("- Não quebrar.");

    expect(cli().status).toBe(0);
    expect(cli("--check").status).toBe(0);
    expect(await read(`${TARGET_DIR}/um.mdc`)).toContain("- Nunca quebrar.");
  });

  it("reprova o `.mdc` editado à mão e o que falta", async () => {
    await synced();
    await write({
      [`${TARGET_DIR}/um.mdc`]: `${await read(`${TARGET_DIR}/um.mdc`)}- Outra.\n`,
      [`${SOURCE_DIR}/dois.md`]: rule(),
    });
    expect(pending()).toEqual({ ...clean, outdated: ["um.mdc"], missing: ["dois.mdc"] });
  });

  it("apaga o `.mdc` gerado que ficou sem fonte", async () => {
    await synced({ [`${SOURCE_DIR}/dois.md`]: rule() });
    await rm(path.join(root, SOURCE_DIR, "dois.md"));
    expect(pending()).toEqual({ ...clean, orphans: ["dois.mdc"] });

    sync(root);
    expect(existsSync(path.join(root, TARGET_DIR, "dois.mdc"))).toBe(false);
    expect(pending()).toEqual(clean);
  });

  it("não apaga a cópia à mão de um `.mdc` gerado, mesmo com o comentário", async () => {
    await synced();
    await write({ [`${TARGET_DIR}/copia.mdc`]: await read(`${TARGET_DIR}/um.mdc`) });
    sync(root);
    expect(existsSync(path.join(root, TARGET_DIR, "copia.mdc"))).toBe(true);
    expect(pending()).toEqual({ ...clean, unlisted: ["copia.mdc"] });
  });

  it("não toca nas exceções nem apaga o `.mdc` à mão fora da lista, mas o acusa", async () => {
    await synced({ [`${TARGET_DIR}/solta.mdc`]: "regra à mão\n" });
    for (const file of HANDWRITTEN) expect(await read(`${TARGET_DIR}/${file}`)).toBe("à mão\n");
    expect(await read(`${TARGET_DIR}/solta.mdc`)).toBe("regra à mão\n");
    expect(pending()).toEqual({ ...clean, unlisted: ["solta.mdc"] });
    expect(cli().status).toBe(1);
  });

  it("acusa a exceção listada que não existe e a que ganhou fonte", async () => {
    await synced();
    const [first = ""] = HANDWRITTEN;
    await rm(path.join(root, TARGET_DIR, first));
    expect(pending()).toEqual({ ...clean, absent: [first] });
    expect(problems(compare(root))[0]).toContain("não existe");

    await write({ [`${SOURCE_DIR}/${first.slice(0, -1)}`]: rule() });
    expect(() => compare(root)).toThrow("não pode ter fonte");
  });

  it("não apaga nada sem a pasta das fontes, e não grava com argumento errado", async () => {
    await synced();
    await write({ [`${SOURCE_DIR}/um.md`]: rule("- Novo.\n") });
    const typo = cli("--chek");
    expect(typo.status).toBe(1);
    expect(typo.stderr).toContain("argumento desconhecido");
    expect(await read(`${TARGET_DIR}/um.mdc`)).not.toContain("- Novo.");

    await rm(path.join(root, SOURCE_DIR), { recursive: true });
    expect(cli().status).toBe(1);
    expect(existsSync(path.join(root, TARGET_DIR, "um.mdc"))).toBe(true);
  });
});

describe("repositório", () => {
  it("está em dia: toda rule tem `description:` e `paths:` e todo `.mdc` é o gerado", () => {
    expect(problems(compare(repository))).toEqual([]);
  });

  it("tem, sem fonte em `.claude/rules/`, exatamente as exceções da lista", () => {
    const files = (folder: string, extension: string) =>
      readdirSync(path.join(repository, folder), { recursive: true, encoding: "utf8" })
        .map((file) => file.replaceAll("\\", "/"))
        .filter((file) => file.endsWith(extension));
    const sources = new Set(files(SOURCE_DIR, ".md").map((file) => `${file}c`));
    const handwritten = files(TARGET_DIR, ".mdc").filter((file) => !sources.has(file));
    expect(handwritten.sort()).toEqual([...HANDWRITTEN].sort());
  });
});
