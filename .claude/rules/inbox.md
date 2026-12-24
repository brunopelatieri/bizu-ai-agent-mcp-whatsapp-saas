---
description: Caixa de entrada no servidor (visibilidade, envio, ingestão, LGPD e retenção)
paths:
  - "src/lib/inbox/**"
  - "src/db/schema/inbox.ts"
  - "src/jobs/inbox.ts"
  - "src/api/inbox*.ts"
  - "src/api/admin-{inbox,retention}.ts"
  - "src/lib/schemas/{inbox,retention}.ts"
---

# Caixa de entrada: o que não quebrar

**Acesso**
- Só `lib/inbox/` consulta `chat_contact*`, `conversation` e `message`; tudo passa por `visibleConversation(actor)`, e fora dele é 404. Gancho de fora chama o serviço (`releaseAssignments*`, `privacy.ts`). A rota só monta o `InboxActor` (a permissão fina fica no serviço); escrita passa por `blockMutationsWhileImpersonating` e entra em `rbac.test.ts` e no `it.each` de `impersonation.test.ts`.
- `tenant_id` vem de `scopeTenantId(scope)` (`withScope`), nunca do aviso nem do corpo. A plataforma usa `withPlatformData`: **nunca** `withPlatformScope`, `customer` de tenant nem `customerId`; só tem a lista (sem fila, dono, `claim`, `assign`, `assignees`, `candidates`, `customer`). `reply` é de `platform_owner` e `platform_support`, a única escrita do suporte em `/admin`; canal, etiqueta e campo seguem `ownerOnly`.

**Gravar e enviar**
- Assumir é `UPDATE ... WHERE assigned_user_id IS NULL`, nunca ler e depois gravar; ingestão é `INSERT ... ON CONFLICT` idempotente; não lidas só por incremento atômico; `last_inbound_at` só avança, e só com mensagem recebida; status só sobe (`failed` só de `queued` ou `sent`).
- Envio só por `queueMessage` + `dispatch`: `queued` antes do provedor, `clientId` idempotente, janela de 24 h conferida no servidor (fechada, só modelo aprovado). Provedor só fora da transação; o que espera o commit vai para `after`.
- Tipo de mídia e anexo pelo **conteúdo** (anexo: só `OUTBOUND_MIME`, 16 MB, antes de gravar); mídia só pela rota autenticada, com `nosniff`, `inline` só para `INLINE_SAFE_MIME`. `media-out/:token` é a **única rota sem sessão** (HMAC de 5 min, só anexo enviado pela equipe, 404 igual): nunca amplie o que serve. Anexo recusado não grava nada.
- `conversation.channel_id` é imutável: trocar de número é outra conversa (`transfer.ts`), com destino por `eligibleTransferChannels`, revalidado na rota. Outras conversas do contato: só as visíveis, sem dono, prévia, contador, nome nem telefone. `transfer-channels` devolve só canal, `eligible` e `reason`: nunca dono, janela, prévia nem conversa; conversa de destino fora do alcance vira `assigned_to_other` antes de qualquer fato dela.
- Vínculo automático só único e com telefone confirmado (`confirmed.ts`; ficha liberada à mão não conta).
- Toda escrita chama `notifyInbox(tx, ...)`, só com ids; o SSE filtra por `noticeVisibleTo`, nunca outra regra.
- Conteúdo, telefone e nome nunca vão a log, `logError`, auditoria, Sentry ou `channel_event.error`; erro do provedor só por `logChannelError`.

**LGPD**
- Excluir cliente ou organização apaga (na organização, também os `channel_event`; objeto só depois do commit); anonimizar `user` só tira autor e vínculo. Exportação só no portal, sem quem atendeu nem `payload`. **Nunca** exporte nem apague pelo vínculo com `user` (telefone só declarado). Exceções: ficha ligada à equipe (D-11), só contatos do telefone confirmado; `claim`, nunca ficha protegida (`isProtectedFromClaim`). Dado pessoal novo entra aqui e em `docs/context/lgpd.md`.

**Retenção e estrela**
- Só `retention.ts` apaga por retenção, nunca rota de tenant; precedência e piso de 24 h só de `planRetention`; quem apaga lê `plan.run` (nulo se desligada). `tenant_id` (ou `IS NULL`) e tipo de canal em toda sentença, mesmo no job.
- Prévia e execução escolhem pelo mesmo `selectVictims`; cada `DELETE`/`UPDATE` confere de novo escopo, estrela e corte.
- Favorita nunca sai por idade nem contagem; a conversa esvaziada fica e não perde datas nem direção; a prévia sai se a última mensagem saiu.
- `retention_policy` e `message_retention_state` são `platformOnlyPolicy()`: o tenant nunca as lê. Escrita só de `platform_owner`, com `blockWhileImpersonating` e auditoria sem `tenant_id`.
- Estrela pede `inbox:reply` e `findVisibleMessage`; o teto não recusa.

Detalhe e motivo: `docs/context/tech/30-caixa-de-entrada.md`.
