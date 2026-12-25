---
description: Camada de modelo de IA (provedores, chave, custo, cota e tetos)
paths:
  - "src/lib/ai/**"
  - "src/db/schema/ai.ts"
  - "src/api/admin-ai.ts"
  - "src/lib/schemas/ai.ts"
---

# Camada de modelo de IA

- Todo modelo é chamado por `streamModel`, `generateModel` ou `embedModel` (`run.ts`). Só `src/lib/ai/providers/` importa pacote de provedor. Prova: `architecture.test.ts`.
- Chave de provedor só em `keys.ts`, e só `run.ts` chama `reveal()`. Nenhuma resposta, log, erro ou auditoria traz a chave, nem parte dela; a exceção são os quatro últimos caracteres da chave própria, só para quem a administra.
- Chave própria que não decifra é `invalid`, nunca ausente: ausente faria a plataforma pagar.
- O erro do provedor não sai de `src/lib/ai/`, nem para o log: vira `AiError`. A mensagem dele pode trazer a conversa ou a chave.
- Módulo de provedor: não lê o ambiente, passa chave e endereço explícitos, desliga guarda e treino de dados, não registra ferramenta executada pelo provedor. Sai apagando a pasta: `npm run check:module-removal -- ai_<provedor>`.
- Quem chama confere antes a feature (`hasFeature`), a permissão e a vaga (`claimMessage`), e devolve a vaga só quando `releasesMessage(erro)`.
- `ai_messages_month` ausente ou `null` é **zero**, nunca ilimitado, no servidor e na tela.
- Chave própria inválida nunca cai para a da plataforma, nem no modelo reserva.
- Com a chave da plataforma: modelo sem preço não roda, e os tetos do dia, da organização e do turno são relidos do banco entre passos. Não conseguiu medir ou conferir: para.
- Só `usage-store.ts` escreve em `ai_usage` e `ai_usage_month`; nenhuma coluna guarda conteúdo. Custo é `bigint` em milionésimos de dólar, nunca `number`.
- Soma entre organizações usa `withPlatformScope`; `withPlatformData` só enxerga linhas sem organização e daria perto de zero.
- Módulo desligado (`AI_CHAT_ENABLED`): 404 nas rotas de IA e menu sem o item.
- Escrita no catálogo: `platform_owner`, fora da personificação, com `confirmIdentity`, auditada só com provedor e estado.
- Teste sem rede: `fakeProvider` (`testing.ts`). Regra de dinheiro ou de chave ganha teste antes do código.
- Pacotes do AI SDK em versão exata; subir um deles pede reler `docs/specs/assistant-chat/ac0-inventario.md`.
- Mudança aqui atualiza `docs/context/tech/33-ia-modelos.md`.

Para entender este domínio, leia: docs/context/tech/33-ia-modelos.md
