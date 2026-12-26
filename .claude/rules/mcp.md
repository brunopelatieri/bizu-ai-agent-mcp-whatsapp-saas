---
description: "MCP: autorização OAuth dos assistentes, conexão, token e principal"
paths:
  - "src/lib/mcp/**"
  - "src/api/mcp.ts"
  - "src/lib/schemas/assistants.ts"
  - "src/db/schema/{oauth,mcp}.ts"
---

# MCP: o que não quebrar

- Token OAuth só vale em `/api/mcp`. Nunca vira sessão, nunca abre rota da API, e o plugin `bearer` não entra.
- A conexão é a verdade, relida a cada pedido (`currentConnection`): vínculo, papel, teto, plano, termo do dia. O token só diz qual é ela.
- `runAs` só é chamado pelo despachante de ferramentas (M2). `blockWhileImpersonating` nega o principal; `requirePlatform`, também, menos o da plataforma (conexão MCP ou chat do `/admin`).
- Conexão da plataforma: só `platform_owner`, 2FA **sempre**, interruptor ligado (`platform-access.ts`), só `GET` de `PLATFORM_READABLE`, nas duas guardas. Rota da lista nunca lê os clientes dos owners. Rota nova nela pede spec.
- Rota do provedor é lista positiva (`OPEN_PROVIDER_ROUTES`): a nova nasce 404, na borda e no gancho. Subiu a versão do Better Auth, reveja a lista em `tests/db/auth.test.ts`.
- Só `POST /api/me/assistants/authorization` autoriza, com cookie, mesma origem e o clique. `consent` e `continue` nunca respondem por fora, e não há aprovação silenciosa.
- Escolha acima do teto é recusada, nunca aparada. O teto e a permissão são conferidos no aceite **e** em cada pedido.
- `token` e `revoke` passam pelas rotas do Bizu (`token-routes.ts`): fila por refresh, reuso revoga **só** a conexão dele (`replay`). Nunca exponha as da biblioteca.
- Erro no `authorize` antes de provar o retorno é 400, nunca redirecionamento.
- Aplicativo só por `MCP_ALLOWED_CLIENTS` (documento) ou `MCP_DCR_ORIGINS` (registro), origem exata. Não afrouxe para um aplicativo conectar: pare e leve a decisão ao proprietário.
- `portalAuth` não recebe nada do provedor. `src/lib/mcp/auth.ts` não importa `@/api/auth` nem `auth/server`.
- Aprovar exclusão: só a pessoa da conexão, com cookie, mesma origem e clique (`approval-routes.ts`). `refusePrincipal` fica em todas, também nas de leitura, e a decisão relê as travas.
- Revogar é do núcleo (`src/lib/auth/mcp-connections.ts`), com o módulo ligado ou não. Caminho novo que tira acesso de alguém chama `revokeConnections`.
- Token, código, `state`, assertion e a query do `authorize` nunca vão a log, auditoria ou resposta de erro.
- Arquivo novo do módulo entra em `OTHER_MODULES.mcp` (`scripts/check-module-removal.mjs`).

Detalhe e motivo: `docs/context/tech/31-mcp.md`.
