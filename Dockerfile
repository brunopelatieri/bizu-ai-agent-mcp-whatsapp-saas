# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1 — Build (client + server bundles do React Router Framework Mode)
# ---------------------------------------------------------------------------
FROM node:24-alpine AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Este estágio também é o alvo `migrate` do docker/compose.prod.yml (`target: build`): tem
# drizzle-kit, tsx, drizzle/ e as fontes. O runtime leva só os .sql, para o modo `--migrate`.

# ---------------------------------------------------------------------------
# Stage — Dependências de produção, enxutas
# ---------------------------------------------------------------------------
# `--omit=optional`: o lock marca vitest, typescript e drizzle-kit como peer opcional, e só
# `--omit=dev` os instala. Mapas, tipos e .md não são lidos em execução. Num estágio próprio porque
# apagar no runtime não encolheria a camada do `npm ci`.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund \
  && find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -iname '*.md' \) -delete

# ---------------------------------------------------------------------------
# Stage 2 — Runtime (apenas deps de produção + artefatos de build)
# ---------------------------------------------------------------------------
FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./

# Artefatos gerados pelo `react-router build` (build/client + build/server)
COPY --from=build /app/build ./build

# Migrations na subida, só para quem define MIGRATION_DATABASE_URL (ver docker-entrypoint.sh).
COPY drizzle ./drizzle
COPY docker-entrypoint.sh ./docker-entrypoint.sh
# O `sed` cobre um checkout sem o `eol=lf` do .gitattributes: com CRLF o `sh` não acha o script.
RUN sed -i 's/\r$//' docker-entrypoint.sh && chmod +x docker-entrypoint.sh

EXPOSE 3000

# Healthcheck usando a rota da API Hono no mesmo processo
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

# O servidor Hono (criado pelo react-router-hono-server) serve assets,
# responde /api/* e delega o resto ao handler SSR do React Router.
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "build/server/index.js"]
