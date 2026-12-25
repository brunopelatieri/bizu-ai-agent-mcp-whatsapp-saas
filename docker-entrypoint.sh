#!/bin/sh
# Com MIGRATION_DATABASE_URL (a URL do bizu_owner), aplica as migrations antes de subir. Serve ao Docker
# Swarm, que ignora `depends_on`: se a migration falha, o contêiner sai, nunca fica saudável, e o
# `failure_action: rollback` mantém a versão anterior no ar. Sem a variável, nada muda.
set -e

if [ -n "$MIGRATION_DATABASE_URL" ]; then
  echo "Aplicando migrations..."
  DIRECT_URL="$MIGRATION_DATABASE_URL" node build/server/index.js --migrate
fi

# O app nunca recebe a senha do dono das tabelas, que atravessaria o RLS.
unset MIGRATION_DATABASE_URL
exec "$@"
