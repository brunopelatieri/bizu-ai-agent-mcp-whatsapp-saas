#!/usr/bin/env node
// Prova que um módulo opcional sai apagando a pasta (os agentes: pastas e linhas de registro):
// tira do lugar, roda typecheck e testes sem ele e devolve tudo, mesmo se algo falhar.
//
//   npm run check:module-removal -- stripe   (pagamento: providers/<id>/)
//   npm run check:module-removal -- sentry   (monitoramento: src/lib/monitoring/sentry/)
//   npm run check:module-removal -- s3       (arquivos: src/lib/storage/providers/s3/)
//   npm run check:module-removal -- ai_openrouter   (IA: src/lib/ai/providers/<id>/)
//   npm run check:module-removal -- ai_chat   (assistente de chat: src/lib/ai-chat/)
//   npm run check:module-removal -- whatsapp_cloud | whatsapp_qr   (canais: src/lib/channels/providers/<id>/)
//   npm run check:module-removal -- agents   (agentes: várias pastas e as linhas de registro)
//   npm run check:module-removal -- agent_tuning   (exemplos dos agentes: sai sozinho, e com os agentes)
//   npm run check:module-removal -- knowledge   (base de conhecimento: várias pastas e arquivos, mais
//                                                as linhas marcadas com "// módulo:knowledge")
//   npm run check:module-removal -- mcp   (assistentes por MCP: src/lib/mcp/, as telas, o schema das
//                                          rotas, os testes e as linhas marcadas com "// módulo:mcp")

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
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
  // As tabelas `ai_*` e a LGPD delas (`src/lib/lgpd/ai-data.ts`) são do núcleo e ficam.
  ai_chat: {
    dir: path.join("src", "lib", "ai-chat"),
    env: { AI_CHAT_ENABLED: "false" },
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

// Ajuste por exemplos: depende dos agentes, que o descobrem pela pasta. A tabela e a LGPD são do núcleo.
const TUNING_LINE = /\/\/ módulo:agent_tuning\s*$/;
OTHER_MODULES.agent_tuning = {
  paths: [
    "src/lib/agent-tuning",
    "src/lib/schemas/agent-tuning.ts",
    "src/api/agent-tuning.ts",
    "src/components/agent-tuning",
    "tests/db/agent-tuning.test.ts",
    // A rule aponta para os arquivos acima: fica órfã sem eles.
    ".claude/rules/agentes-exemplos.md",
    ".cursor/rules/agentes-exemplos.mdc",
  ],
  lines: { "src/api/app.ts": TUNING_LINE },
  env: { AGENT_TUNING_ENABLED: "false" },
};

// Agentes: o módulo é maior que uma pasta. Saem os caminhos abaixo e as linhas que o registram
// (`lines`). Schema, migration, LGPD, permissões e features do plano são do núcleo e ficam. O ajuste por
// exemplos depende dele e sai junto.
OTHER_MODULES.agents = {
  paths: [
    ...OTHER_MODULES.agent_tuning.paths,
    "src/lib/agents",
    "src/lib/schemas/agent.ts",
    "src/lib/schemas/agent-runs.ts",
    "src/api/agents.ts",
    "src/api/agent-guards.ts",
    "src/api/agent-runs.ts",
    "src/jobs/agents.ts",
    "src/components/agents",
    "src/pages/app/agentes-page.tsx",
    "src/pages/app/agentes-execucoes-page.tsx",
    "src/pages/app/agentes-execucao-page.tsx",
    "src/routes/app.agents.executions.tsx",
    "src/routes/app.agents.executions.$runId.tsx",
    "src/pages/app/agentes-editor-page.tsx",
    "src/pages/app/agentes-settings-page.tsx",
    "src/routes/app.agents.tsx",
    "src/routes/app.agents.$id.tsx",
    "src/routes/app.settings.agents.tsx",
    "tests/db/agent-helpers.ts",
    "tests/db/agent-crud.test.ts",
    "tests/db/agent-data.test.ts",
    "tests/db/agent-isolation.test.ts",
    "tests/db/agent-limits.test.ts",
    "tests/db/agent-playground.test.ts",
    "tests/db/agent-budget.test.ts",
    "tests/db/agent-impersonation.test.ts",
    "tests/db/agent-rbac.test.ts",
    "tests/db/agent-read-only.test.ts",
    "tests/db/agent-run-visibility.test.ts",
    "tests/db/agent-run-helpers.ts",
    "tests/db/agent-writes.test.ts",
    // A rule aponta para os arquivos acima: fica órfã sem eles.
    ".claude/rules/agentes.md",
    ".cursor/rules/agentes.mdc",
  ],
  lines: {
    "src/api/app.ts": new RegExp(`\\bagentRoutes\\b|${TUNING_LINE.source}`),
    "src/routes.ts": /routes\/app(\.settings)?\.agents[.$]/,
    "src/jobs/index.ts": /\/\/ módulo:agents\s*$/,
    "src/jobs/queues.ts": /\/\/ módulo:agents\s*$/,
  },
  env: { AGENTS_ENABLED: "false", AGENT_TUNING_ENABLED: "false" },
};

// Base de conhecimento: como os agentes, pastas e as linhas que a registram. Schema, migration, LGPD,
// permissões e a feature do plano são do núcleo e ficam.
OTHER_MODULES.knowledge = {
  paths: [
    "src/lib/knowledge",
    "src/lib/schemas/knowledge.ts",
    "src/api/knowledge.ts",
    "src/jobs/knowledge.ts",
    "src/components/knowledge",
    "src/pages/knowledge-page.tsx",
    "src/pages/knowledge-base-page.tsx",
    "src/pages/knowledge-document-page.tsx",
    "src/routes/app.knowledge.tsx",
    "src/routes/app.knowledge.$baseId.tsx",
    "src/routes/app.knowledge.$baseId.$documentId.tsx",
    "tests/db/knowledge-helpers.ts",
    "tests/db/knowledge-api.test.ts",
    "tests/db/knowledge-ingest.test.ts",
    "tests/db/knowledge-lgpd.test.ts",
    "tests/db/knowledge-isolation.test.ts",
    "tests/db/knowledge-reindex.test.ts",
    // A rule aponta para os arquivos acima: fica órfã sem eles.
    ".claude/rules/conhecimento.md",
    ".cursor/rules/conhecimento.mdc",
  ],
  lines: Object.fromEntries(
    [
      "src/api/app.ts",
      "src/jobs/index.ts",
      "src/jobs/queues.ts",
      "src/lib/constants/app-nav.ts",
      "src/routes.ts",
    ].map((file) => [file, /\/\/ módulo:knowledge\s*$/]),
  ),
  env: { KNOWLEDGE_ENABLED: "false" },
};

// MCP: a pasta se registra sozinha. O principal, a revogação das conexões, as tabelas `oauth_*` e
// `mcp_connection` e a LGPD delas são do núcleo e ficam.
OTHER_MODULES.mcp = {
  paths: [
    "src/lib/mcp",
    "src/lib/schemas/assistants.ts",
    "src/lib/email/templates/assistant-connected.ts",
    "src/components/assistants",
    "src/pages/authorize-assistant-page.tsx",
    "src/pages/app/assistentes-page.tsx",
    "src/pages/admin/assistants-page.tsx",
    "src/routes/auth/authorize-assistant.tsx",
    "src/routes/app.settings.assistants.tsx",
    "src/routes/admin/assistants.tsx",
    "tests/db/mcp-helpers.ts",
    "tests/db/mcp-isolation.test.ts",
    "tests/db/mcp-atendimento.test.ts",
    "tests/db/mcp-audit.test.ts",
    "tests/db/mcp-email.test.ts",
    "tests/db/mcp-management.test.ts",
    "tests/db/mcp-authorization.test.ts",
    "tests/db/mcp-connections.test.ts",
    "tests/db/mcp-contract.test.ts",
    "tests/db/mcp-activity.test.ts",
    "tests/db/mcp-disabled.test.ts",
    "tests/db/mcp-limits.test.ts",
    "tests/db/mcp-platform.test.ts",
    "tests/db/mcp-principal.test.ts",
    "tests/db/tool-confirmation.test.ts",
    "tests/db/approval.test.ts",
    // A rule aponta para os arquivos acima: fica órfã sem eles.
    ".claude/rules/mcp.md",
    ".cursor/rules/mcp.mdc",
  ],
  lines: Object.fromEntries(
    [
      "src/components/app/app-nav.tsx",
      "src/components/app/settings-nav.tsx",
      "src/lib/constants/admin-nav.ts",
      "src/lib/constants/app-nav.ts",
      "src/routes.ts",
    ].map((file) => [file, /\/\/ módulo:mcp\s*$/]),
  ),
  env: { MCP_ENABLED: "false" },
};

const other = OTHER_MODULES[id];
const modulePaths = other?.paths ?? [
  other?.dir ?? path.join("src", "lib", "payments", "providers", id),
];
const moduleLines = other?.lines ?? {};
const moduleName = other?.paths ? `módulo ${id}` : modulePaths[0];
const moduleEnv = other?.env ?? { PAYMENT_PROVIDERS: "" };
const parkingDir = ".tmp-module-removal";
const parked = (index) => path.join(parkingDir, `${id}-${index}`);

const missing = modulePaths.filter((item) => !existsSync(item));
if (missing.length > 0) {
  console.error(`Módulo não encontrado: ${missing.join(", ")}`);
  process.exit(1);
}

/** Conteúdo original dos arquivos de registro, para devolver byte a byte. */
const originals = new Map();

function restore() {
  for (const [file, content] of originals) writeFileSync(file, content);
  modulePaths.forEach((item, index) => {
    if (existsSync(parked(index))) renameSync(parked(index), item);
  });
  rmSync(parkingDir, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    restore();
    process.exit(1);
  });
}

function run(script) {
  console.log(`\n> npm run ${script}, sem ${moduleName}`);

  const { status } = spawnSync(`npm run ${script}`, {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...moduleEnv },
  });

  return status === 0;
}

let ok = false;
try {
  mkdirSync(parkingDir, { recursive: true });
  modulePaths.forEach((item, index) => {
    renameSync(item, parked(index));
  });
  for (const [file, pattern] of Object.entries(moduleLines)) {
    const content = readFileSync(file, "utf8");
    originals.set(file, content);
    const kept = content.split("\n").filter((line) => !pattern.test(line));
    writeFileSync(file, kept.join("\n"));
  }

  ok = run("typecheck") && run("test");
} finally {
  restore();
}

console.log(
  ok
    ? `\nOK: o sistema compila e passa nos testes sem o módulo ${id}.`
    : `\nFALHOU: algo fora de ${moduleName} ainda depende do módulo.`,
);
process.exit(ok ? 0 : 1);
