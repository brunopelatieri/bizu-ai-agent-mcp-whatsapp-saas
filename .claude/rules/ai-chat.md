---
description: Assistente de chat (turno, conversa privada, configuração, LGPD e telas)
paths:
  - "src/*/ai-chat/**"
  - "src/api/ai-chat.ts"
  - "src/lib/schemas/ai-chat.ts"
  - "src/components/ai/**"
---

# Assistente de chat: o que não quebrar

**Acesso**
- A conversa é **da pessoa**: a RLS só separa organizações, então o dono (`ownedBy`) vai em todo `where`. De outra pessoa é 404, inclusive para o owner e o suporte. Só `thread-store.ts` e `turn-lock.ts` tocam `ai_thread` e `ai_message` (e `lgpd/ai-data.ts`). Prova: `architecture.test.ts`.
- Rota nova usa `teamGuards`, a permissão, `blockWhileImpersonating` (também na leitura de conversa) e `requireChatOn`. Falha sempre fechada: feature ausente, chat desligado ou termo antigo é `AI_DISABLED`.
- Exceção de `read_only` só por método e caminho exatos, nunca por prefixo.
- `/admin` (`routes/admin.ts`, `platform/`): só `mayUseAdminChat` (proprietário, 2FA sempre, sem personificação) e interruptor ligado; dono com `tenantId` nulo, nunca lido no `/app`, nem o contrário. Rota de conversa nos dois lados mora em `mountConversation`; guarda fica com quem monta. Sem vaga do mês, anexo nem agente.
- `/portal` (`routes/portal.ts`, `portal/`): dono = conta **e** ficha. A equipe só vê contagem. Desligado é 404. Motivo interno da organização não sai (`portal/errors.ts`). Limite do dia: sob a trava.
- Token OAuth nunca vale aqui; o corpo nunca decide dono, organização, modelo, histórico, instrução nem ferramenta (`strictObject`).

**Turno**
- Ordem das travas: da mais barata à mais cara, e `claimMessage` por último. A pergunta é gravada antes de chamar o provedor.
- Quem decide que é continuação é o servidor (`pending_continue`), nunca o corpo.
- Toda gravação do turno exige `active_turn_id` igual ao dele. A conversa é solta uma vez, em todo desfecho.
- O motor é um só (`startTurn`): cada lado traz o próprio plano, sempre com `stillAllowed`.
- `acquireTurn` trava pessoa, vínculo (no `/admin`, a conta) e conversa, nesta ordem; a remoção de membro segue a mesma. Não inverta.
- O turno não depende do navegador; parar é outro pedido. Entre passos e a cada 2 s, `stillAllowed` relê o que autorizou; não conseguiu conferir: para.
- Nada do provedor sai: a lista de `ui-stream.ts` é do que **passa**. Raciocínio nunca é gravado nem exibido.
- Conteúdo de conversa nunca vai para log, auditoria ou erro; as instruções do owner também não.

**Ferramentas**
- O chat não chama rota nem banco para responder ao modelo: `tools.ts` monta principal e acesso, `selectTools` escolhe e o despachante executa. `tool-adapter.ts` não conhece nome de ferramenta nem de conjunto. O escopo é o do principal (`bindTools`): `plataforma` só no `/admin`, `portal` só no portal.
- Escrita e exclusão ficam com a trava fechada em `accessOf` até a AC4 e a AC5.
- A autoridade é relida antes de cada passo e de cada ferramenta; perder uma ferramenta que o turno tinha o encerra.
- Dado pessoal: a área pede o interruptor, e ligar o interruptor pede a senha.
- Resultado guardado só volta ao modelo se a ferramenta ainda está no turno (`buildHistory`, `tools`), e só sai na API por `visibleParts`.
- O resultado nunca aparece na tela (só "Fontes", montada de ids conferidos). O contexto de tela é `{ kind, id }`: sem texto e sem gravar.

**Anexos**
- `file` com `owner_type = ai_message` é reservado: `/api/files*` recusa, e só a rota do assistente o entrega, ao dono. Quem apaga conversa leva os arquivos (`lgpd/ai-data.ts`).

**Termo, aviso e LGPD**
- Mudou o sentido do termo ou do aviso (`terms.ts`): suba a versão. Ligar pede termo vigente e senha.
- Tabela ou campo novo com dado da conversa entra em `src/lib/lgpd/ai-data.ts` (exportar, apagar, podar), que é núcleo e roda sem o módulo.

**Tela**
- Só `src/components/ai-chat/` importa `ai` e `@ai-sdk/react`; só `src/components/ai/markdown.tsx` importa `react-markdown`. A tela não importa de `src/lib/ai-chat/`.
- Markdown sem HTML e sem imagem; só link interno é clicável.
- Ferramenta de saída ou de compromisso nunca entra sem spec própria.

Para entender este domínio, leia: docs/context/tech/34-assistente-chat.md
