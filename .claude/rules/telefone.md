---
description: Telefone verificado e único (estado, pedidos, portão e envio do link)
paths:
  - "src/lib/phone/**"
  - "src/components/phone/**"
  - "src/api/phone-*.ts"
  - "src/jobs/phone.ts"
  - "src/db/phone-check.ts"
  - "src/db/schema/phone.ts"
  - "src/pages/verify-phone-page.tsx"
  - "src/lib/schemas/phone.ts"
  - "src/lib/tenant/team-customer.ts"
---

# Telefone verificado e único: o que não quebrar

**Estado e unicidade**
- Nunca grave só `phone`: use `phoneValues` (`columns.ts`). Quem grava ou troca `phone_key` grava também o estado (`verifiedPhone(via)` ou `UNVERIFIED_PHONE`), nunca mantém a confirmação do número antigo.
- "O telefone vale?" só por `confirmed.ts` (`userPhoneConfirmed*`), nunca por `user.phone_verified_at` direto: a liberação de uma organização vale só nela.
- Nas contas, a unicidade é por grupo e só entre confirmados (`uniqueness.ts`, com `lockPhoneKey`). A ficha se liga à pessoa da equipe (`customer.user_id`) só por `team-customer.ts`, e só a quem tem o telefone confirmado.
- Telefone nunca vai a log.

**Pedidos**
- Confirmar, abrir, fechar ou mover pedido só por `requests.ts`. Nada do que uma organização atesta (à mão ou pelo link) confirma conta fora dela; só o pedido da plataforma confirma para o sistema inteiro.
- Token de verificação: só em hash, uso único, consumido por POST **autenticado**, com o token no corpo e o cadastro tirado da sessão. Nunca rota pública de confirmação nem token no caminho. A página do link não tem `loader`; o botão faz o POST.
- Trocar o número de um cadastro existente é pelo pedido de troca (`purpose = 'change'`): o antigo vale até o novo ser confirmado; nunca grave `phone_key` novo por `PATCH`.
- `claim` (D-1) só nasce em `openPortalClaim`: a ficha nova só existe depois do link confirmado na sessão do portal de quem se cadastrou; a liberação à mão nunca o fecha; ficha com conta no portal, ligada à equipe ou bloqueada nunca é apagada por ele; o `payload` (nome e e-mail) só existe com o pedido aberto.

**Portão (`PHONE_VERIFICATION_REQUIRED`, padrão `true`)**
- `requireAuth` e `requirePortalAuth` barram com 403 `PHONE_UNVERIFIED` pelo predicado de `gate.ts`: conta confirmada no sistema; membro comum também pela liberação da organização **ativa**; owner e equipe da plataforma **só** com a confirmação do sistema; no portal, a ficha da organização em uso.
- Rota nova já nasce bloqueada: a lista do que passa (`phone-gate.ts`) é só para confirmar, trocar o número, sair ou pedir a exclusão da conta, com motivo, e `tests/db/phone-gate.test.ts` percorre todas. Rota que serve dado privado fora desses middlewares aplica o mesmo portão.
- Nunca abra o portão para contornar falha.

**Envio e tela**
- O link sai **só** por canal do mesmo escopo do pedido (conferido na função que envia e por gatilho), fora da caixa de entrada; o `claim` segue a mesma cascata, sem restrição própria de canal.
- O token nunca vai a payload de job, log, auditoria nem `attempts`. Falar com o provedor vem antes da transação; erro dele só por `logChannelError`.
- Hook de auth só enfileira o envio por `dispatch.ts`, nunca importa `delivery.ts` nem canal (ciclo de imports).
- A tela nunca reconstitui o número que a rota devolve e sempre diz que a liberação à mão não prova a posse. Troca na tela só por `PhoneChangeSection`. Pedido `claim` aparece sem "Liberar".
- Fila de liberação: `<Can resource="phone" action="confirm">` (a rota que lista exige a permissão); em `/admin/usuarios` só para o proprietário; a tela só consome rotas existentes.

Detalhe e motivo: `docs/context/tech/28-crm-cadastro.md`.
