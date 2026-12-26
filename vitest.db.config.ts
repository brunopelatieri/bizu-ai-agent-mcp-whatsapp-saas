import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

// `npm run test:db`: testes que exigem o Postgres do Docker com as migrations
// aplicadas. Lê DATABASE_URL e DIRECT_URL de .env.local (ou do ambiente, no CI).
config({ path: ".env.local" });
config();

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/db/**/*.test.ts", "src/lib/channels/providers/**/*.db.test.ts"],
    // Fila de `phone.verify` desligada por padrão (ver o arquivo).
    setupFiles: ["tests/db/setup.ts"],
    // Fixos: os testes simulam um proxy e nunca enviam e-mail de verdade.
    env: {
      NODE_ENV: "test",
      APP_URL: "http://localhost:5173",
      EMAIL_PROVIDER: "memory",
      TRUSTED_PROXY_HOPS: "1",
      // Os testes de auth cobrem o fluxo com verificação; `auth-no-verification.test.ts`
      // troca para o padrão do template (desligada).
      EMAIL_VERIFICATION_REQUIRED: "true",
      // O contrário do padrão (D-2, `true`): os outros arquivos criam contas com o telefone
      // pendente para conferir outras regras (pedidos, envio, unicidade, vínculo). O portão é
      // conferido em `tests/db/phone-gate.test.ts`, que liga a variável e percorre todas as rotas.
      PHONE_VERIFICATION_REQUIRED: "false",
      // Módulo de IA ligado: com ele desligado as rotas respondem 404 antes de qualquer guarda, e os
      // testes que percorrem todas as rotas não as provariam. Nenhum teste fala com provedor.
      AI_CHAT_ENABLED: "true",
      AI_PROVIDERS: "",
      // O mesmo para os agentes.
      AGENTS_ENABLED: "true",
      // O ajuste por exemplos fica desligado: exige os agentes, e há teste que os desliga. O dele liga.
      AGENT_TUNING_ENABLED: "false",
      // Base de conhecimento ligada pelo mesmo motivo (exige o Postgres com pgvector).
      KNOWLEDGE_ENABLED: "true",
      // MCP ligado pelo mesmo motivo. Os documentos dos aplicativos vêm de um transporte falso.
      MCP_ENABLED: "true",
      MCP_ALLOWED_CLIENTS: "https://claude.ai,https://chatgpt.com",
    },
    // Testes compartilham um banco: nada de paralelismo entre arquivos.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
