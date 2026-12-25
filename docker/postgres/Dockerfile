# Postgres 16 (a imagem oficial alpine) com o pgvector compilado: é o banco dos dois compose e do CI.
# A base é a mesma `postgres:16-alpine` de antes, para um volume existente subir sem `REINDEX` (a
# imagem `pgvector/pgvector` é Debian, com outra ordenação de texto). Trocar a versão do pgvector é
# trocar os dois `ARG` abaixo; depois rode `ALTER EXTENSION vector UPDATE` em cada banco.

FROM postgres:16-alpine AS pgvector
ARG PGVECTOR_VERSION=v1.0.0
# Commit da tag: se ela for movida, o build para.
ARG PGVECTOR_COMMIT=5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc
RUN apk add --no-cache build-base git
# OPTFLAGS vazio: sem `-march=native`, a imagem roda em qualquer máquina da mesma arquitetura.
RUN git clone --depth 1 --branch "$PGVECTOR_VERSION" https://github.com/pgvector/pgvector.git /tmp/pgvector \
  && cd /tmp/pgvector \
  && test "$(git rev-parse HEAD)" = "$PGVECTOR_COMMIT" \
  && make OPTFLAGS="" with_llvm=no \
  && make install with_llvm=no

FROM postgres:16-alpine
COPY --from=pgvector /usr/local/lib/postgresql/vector.so /usr/local/lib/postgresql/
COPY --from=pgvector /usr/local/share/postgresql/extension/vector* /usr/local/share/postgresql/extension/
