#!/usr/bin/env node
// Prova que um módulo opcional sai apagando a pasta: tira a pasta do lugar, roda typecheck
// e testes sem ela e devolve a pasta, mesmo se algo falhar.
//
//   npm run check:module-removal -- stripe   (pagamento: providers/<id>/)
//   npm run check:module-removal -- sentry   (monitoramento: src/lib/monitoring/sentry/)
//   npm run check:module-removal -- s3       (arquivos: src/lib/storage/providers/s3/)
//   npm run check:module-removal -- ai_openrouter   (IA: src/lib/ai/providers/<id>/)
//   npm run check:module-removal -- whatsapp_cloud | whatsapp_qr   (canais: src/lib/channels/providers/<id>/)
//   npm run check:module-removal -- knowledge   (base de conhecimento: várias pastas e arquivos, mais
//                                                as linhas marcadas com "// módulo:knowledge")

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const id = process.argv[2] ?? "stripe";

if (!/^[a-z][a-z0-9_]*$/.test(id)) {
  console.error(`Id de módulo inválido: ${id}`);
  process.exit(1);
}

// Módulos que não são provedor de pagamento: pasta e variável que os liga.
const OTHER_MODULES = {
  sentry: {
    dir: path.join("src", "lib", "monitoring", "sentry"),
    env: { SENTRY_DSN: "" },
  },
  s3: {
    dir: path.join("src", "lib", "storage", "providers", "s3"),
    env: { STORAGE_PROVIDER: "local" },
  },
};

// Canais de mensagem: a pasta sai e CHANNEL_PROVIDERS volta a ficar vazio.
for (const channel of ["whatsapp_cloud", "whatsapp_qr"]) {
  OTHER_MODULES[channel] = {
    dir: path.join("src", "lib", "channels", "providers", channel),
    env: { CHANNEL_PROVIDERS: "" },
  };
}

// Provedores de IA: a pasta sai e AI_PROVIDERS volta a ficar vazio.
for (const provider of ["openrouter", "anthropic", "openai", "xai", "google"]) {
  OTHER_MODULES[`ai_${provider}`] = {
    dir: path.join("src", "lib", "ai", "providers", provider),
    env: { AI_PROVIDERS: "" },
  };
}

const filesIn = (dir, pattern) =>
  readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(dir, name));

// Base de conhecimento: não é um provedor, é um módulo inteiro. Saem as pastas e os arquivos dele e,
// dos arquivos do núcleo, as linhas marcadas. Tabelas, LGPD e permissões ficam.
if (id === "knowledge") {
  OTHER_MODULES.knowledge = {
    dir: path.join("src", "lib", "knowledge"),
    paths: [
      path.join("src", "components", "knowledge"),
      path.join("src", "api", "knowledge.ts"),
      path.join("src", "jobs", "knowledge.ts"),
      path.join("src", "lib", "schemas", "knowledge.ts"),
      ...filesIn(path.join("src", "pages"), /^knowledge-/),
      ...filesIn(path.join("src", "routes"), /^app\.knowledge/),
      ...filesIn(path.join("tests", "db"), /^knowledge-/),
      // A rule aponta só para o que sai: sem os arquivos, o medidor de contexto a reprova (T7).
      path.join(".claude", "rules", "conhecimento.md"),
      path.join(".cursor", "rules", "conhecimento.mdc"),
    ],
    lines: [
      path.join("src", "api", "app.ts"),
      path.join("src", "jobs", "index.ts"),
      path.join("src", "jobs", "queues.ts"),
      path.join("src", "lib", "constants", "app-nav.ts"),
      path.join("src", "routes.ts"),
    ],
    env: { KNOWLEDGE_ENABLED: "false" },
  };
}

const other = OTHER_MODULES[id];
const moduleDir =
  other?.dir ?? path.join("src", "lib", "payments", "providers", id);
const moduleEnv = other?.env ?? { PAYMENT_PROVIDERS: "" };
const parkingDir = ".tmp-module-removal";
const targets = [moduleDir, ...(other?.paths ?? [])];
const marker = `// módulo:${id}`;
/** Conteúdo original dos arquivos que perdem linhas. */
const originals = new Map();
const parked = (target) => path.join(parkingDir, target.replaceAll(path.sep, "__"));

if (!existsSync(moduleDir)) {
  console.error(`Módulo não encontrado: ${moduleDir}`);
  process.exit(1);
}

function restore() {
  for (const [file, content] of originals) writeFileSync(file, content);
  for (const target of targets) {
    if (existsSync(parked(target))) renameSync(parked(target), target);
  }
  rmSync(parkingDir, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    restore();
    process.exit(1);
  });
}

function run(script) {
  console.log(`\n> npm run ${script}, sem ${moduleDir}`);

  const { status } = spawnSync(`npm run ${script}`, {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...moduleEnv },
  });

  return status === 0;
}

mkdirSync(parkingDir, { recursive: true });

let ok = false;
try {
  for (const target of targets) renameSync(target, parked(target));
  for (const file of other?.lines ?? []) {
    const content = readFileSync(file, "utf8");
    originals.set(file, content);
    writeFileSync(
      file,
      content
        .split("\n")
        .filter((line) => !line.trimEnd().endsWith(marker))
        .join("\n"),
    );
  }
  ok = run("typecheck") && run("test");
} finally {
  restore();
}

console.log(
  ok
    ? `\nOK: o sistema compila e passa nos testes sem o módulo ${id}.`
    : `\nFALHOU: algo fora de ${moduleDir} ainda depende do módulo.`,
);
process.exit(ok ? 0 : 1);
