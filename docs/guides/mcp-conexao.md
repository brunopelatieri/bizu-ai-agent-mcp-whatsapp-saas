# Conectar um assistente de IA ao Bizu (MCP)

Claude, ChatGPT e Grok podem consultar uma organização do Bizu pelo protocolo MCP, com a conta e as
permissões de quem autorizou. O módulo vem **desligado**.

Primeira versão, conferida na documentação oficial dos aplicativos em 2026-12-24. **Situação da
prova:** só o Claude foi testado com o aplicativo real, e com o protótipo, não com este código; ChatGPT
e Grok só com clientes simulados. Nesta versão só há consultas: o básico da
conexão, clientes e atendimento (os dois com o interruptor de dados de clientes) e a organização. No
atendimento, cada pessoa lê só as conversas que vê na tela, sem telefone nem arquivos. A edição chega nas
próximas fases.

## 1. Para quem publica

### Variáveis

| Variável | Padrão | O que faz |
|---|---|---|
| `MCP_ENABLED` | `false` | Liga o módulo. Só o texto `true` |
| `MCP_ALLOWED_CLIENTS` | vazio | Origens `https` dos aplicativos aceitos, por documento (CIMD). Vazio: ninguém conecta |
| `MCP_DCR_ORIGINS` | vazio | Origens de retorno aceitas no registro automático (DCR). Vazio: registro desligado |
| `MCP_RATE_PER_MIN` | `120` | Chamadas por conexão e por minuto |
| `MCP_RATE_WRITE_PER_MIN` | `20` | Reservada para as ferramentas de escrita |

Para Claude e ChatGPT:

```bash
MCP_ENABLED=true
MCP_ALLOWED_CLIENTS=https://claude.ai,https://chatgpt.com
```

No deploy por stack (Portainer), as variáveis já estão em `x-app-environment`.

### Endereço e proxy

- `APP_URL` é o endereço público, em `https`, exatamente como a pessoa vai digitar. O endereço do MCP
  é `APP_URL` + `/api/mcp`.
- O proxy **não redireciona** `/api/mcp` nem `/.well-known/*` (nem de `www`, nem de barra final).
- O endereço precisa responder por IPv4.
- Se houver WAF ou proteção contra robôs, libere as faixas de saída da
  [Anthropic](https://platform.claude.com/docs/en/api/ip-addresses) e da
  [OpenAI](https://openai.com/chatgpt-connectors.json). Liberar não é controlar: nunca use IP para
  decidir quem pode conectar.

### Plano

O recurso é a feature `mcp` do plano, e o limite `mcp_connections` diz quantas conexões a organização
pode ter (sem o limite, não há teto). Edite em `/admin/planos`.

### Conexão da plataforma

O proprietário da plataforma pode consultar o `/admin` por um assistente: resumo, organizações, planos e
contas, com nome e e-mail. Só consulta, e nunca os clientes das organizações. Vem desligada.

1. Ative a verificação em duas etapas na sua conta.
2. Em **/admin/assistentes**, leia e aceite o termo da plataforma e ligue (pede a senha e o código).
3. No aplicativo, adicione o mesmo endereço e, na tela do Bizu, escolha **Plataforma (administração)**.

Prefira um conector só para isso. Perder o papel ou desligar a verificação em duas etapas corta o acesso
na chamada seguinte; se voltarem, a conexão volta a valer. **Desligar** em `/admin/assistentes` encerra
de vez todas as conexões da plataforma. O suporte não conecta.

### Desligar tudo

`MCP_ENABLED=false` e novo deploy: todas as rotas do módulo respondem 404 e nenhum token vale. As
conexões ficam gravadas e voltam a valer se o módulo for religado. Para encerrar de vez, desligue antes
em cada organização ou revogue em `/admin/assistentes`.

Em `/admin/assistentes` aparecem os aplicativos aceitos, as conexões de cada organização e os
aplicativos que já se apresentaram. O suporte lê; só o proprietário da plataforma revoga.

## 2. Para o proprietário da organização

Em **Configurações → Assistentes → Organização**:

1. Leia e aceite o termo.
2. Escolha o teto: criar e editar, pedir exclusão, áreas. Nenhuma conexão passa dele.
3. **Liberar dados de clientes** é um interruptor à parte: sem ele, as áreas com dado de cliente não
   podem ser marcadas.
4. **Ligar assistentes** (pede a sua senha).

Depois disso, cada pessoa da equipe conecta a própria conta. Você vê e revoga as conexões de todos.
**Desligar assistentes** revoga todas de uma vez.

Com a organização em somente leitura (assinatura vencida), os botões de revogar e desligar ficam
recusados. Para cortar um acesso nesse estado, a pessoa troca a senha ou o proprietário da
plataforma revoga. Remover o conector no aplicativo para o uso ali, mas não garante a revogação no
Bizu: nem todo aplicativo avisa o servidor.

## 3. Passo a passo por aplicativo

Em todos: o endereço é o que aparece em **Configurações → Assistentes → Minhas conexões**. Na tela do
Bizu que se abre, confira o **nome e o endereço** do aplicativo, escolha a organização, marque o que
ele poderá fazer, aceite o termo e clique em **Autorizar**. Não preencha ID nem segredo de cliente em
aplicativo nenhum.

### Claude (web e desktop) — conferido em 2026-12-24

1. **Customize → Connectors → Add custom connector** e informe o endereço.
2. Na autenticação (OAuth), escolha **Claude's OAuth client (CIMD)**, ou **Use Claude's published
   identity**. **Não** escolha o registro automático.
3. **Add** e, se aparecer, **Connect**. Autorize na tela do Bizu.
4. Em conversa nova: **+ → Connectors**, ligue o conector e peça "me diga o contexto da conexão".

Em plano de equipe, o Owner do Claude adiciona o conector para a organização e cada pessoa conecta a
própria conta. Ferramenta nova pode exigir conversa nova.

Para remover: abra o conector em `claude.ai/customize/connectors` → três pontos → **Remove**.

### Claude Code — conferido em 2026-12-24

```bash
claude mcp add --transport http bizu https://SEU-ENDERECO/api/mcp
```

Depois, `/mcp` dentro do Claude Code para autorizar. O retorno é um programa no próprio computador, e a
tela do Bizu avisa: só autorize se foi você que acabou de pedir.

### ChatGPT (só na web) — conferido em 2026-12-24, não testado com o aplicativo real

1. Em `chatgpt.com/plugins`: **+ → Add custom MCP server**, informe nome e endereço, autenticação
   **OAuth**, marque o aviso e crie.
2. Se houver escolha do tipo de registro, use **CIMD** e deixe ID e segredo vazios.
3. Autorize na tela do Bizu. No aplicativo de desktop, o pedido pode aparecer como "Codex".
4. Instale o plugin, abra conversa nova, digite `@` e escolha-o.

A lista de ferramentas só atualiza com **Refresh** no plugin, seguido de conversa nova. Se ele reclamar
do tamanho da lista, ligue menos áreas. As fontes da OpenAI divergem sobre quais planos têm o recurso.

### Grok (grok.com) — conferido em 2026-12-24, não testado com o aplicativo real

1. **grok.com/connectors → New Connector → Custom** e informe o endereço.
2. Autorize na tela do Bizu.

A documentação oficial não diz como o Grok se identifica; relatos apontam para registro automático.
Se ele não chegar à tela de autorização, a saída é pôr a origem de retorno dele em `MCP_DCR_ORIGINS`.
A tela passa a avisar que o nome do aplicativo não foi conferido.

### O que cada um exige

| | Claude | ChatGPT | Grok (grok.com) |
|---|---|---|---|
| Onde adiciona | Customize → Connectors (web e desktop) | chatgpt.com/plugins (só web) | grok.com/connectors |
| Planos | Todos; o gratuito aceita um conector | Business, Enterprise e Edu na ajuda; Plus e Pro na tabela de preços | "Todos" na página oficial; há relato de que exige plano pago |
| Identificação | CIMD, se o servidor anuncia CIMD e `none` | CIMD preferido, com `private_key_jwt` | Não documentado |
| Retorno | `https://claude.ai/api/mcp/auth_callback` | `https://chatgpt.com/connector_platform_oauth_redirect` | Não publicado, e já mudou |
| Limites documentados | Resultado até ~150.000 caracteres; 240 s por chamada | `instructions` com os 512 primeiros caracteres autossuficientes | Nenhum |

Fontes: Claude ([autenticação](https://claude.com/docs/connectors/building/authentication.md),
[problemas](https://claude.com/docs/connectors/building/troubleshooting.md),
[conector próprio](https://claude.com/docs/connectors/custom/add-unlisted.md)); ChatGPT
([autenticação](https://developers.openai.com/plugins/build/auth.md),
[modo desenvolvedor](https://developers.openai.com/api/docs/guides/developer-mode.md),
[ajuda](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)); Grok
([conectores](https://docs.grok.com/grok/connectors)).

## 4. O que o assistente faz e o que nunca faz

**Faz:** age como a pessoa que autorizou, na organização escolhida, dentro do que o papel dela permite
e do teto da organização. Tudo é conferido a cada chamada: mudou o papel, o plano ou o teto, vale na
chamada seguinte. O que ele fizer aparece na auditoria como feito pela pessoa, **via assistente**.

**Nunca:** entra na API ou nas telas do Bizu como se fosse a pessoa; enxerga outra organização; envia
mensagem de WhatsApp ou e-mail; convida; cobra; exclui conta ou organização (LGPD); personifica.
Exclusão de registro, quando existir, será um pedido que a pessoa aprova na tela do Bizu.

Uma conexão vale por pessoa, aplicativo e organização: autorizar o mesmo aplicativo num segundo
aparelho substitui a primeira.

## 5. Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Pede login sem parar, ou 401 em laço | O endereço digitado não é igual a `APP_URL` + `/api/mcp` |
| "Aplicativo não aceito" | A origem não está em `MCP_ALLOWED_CLIENTS` (ou em `MCP_DCR_ORIGINS`), ou foi escolhido o registro automático no Claude |
| "Pedido inválido ou vencido" | A tela de autorização ficou aberta tempo demais: recomece no aplicativo |
| "Nenhuma organização disponível" | Recurso desligado na organização, plano sem `mcp`, papel sem permissão ou 2FA exigido e não ativado |
| `invalid_client` no ChatGPT | Ele não enviou a assinatura que declarou usar. **Não afrouxe a autenticação:** leve o caso a quem mantém o Bizu |
| A conexão sumiu | Troca de senha, saída da organização, recurso desligado, revogação pelo owner ou pela plataforma, ou nova autorização do mesmo aplicativo |

## 6. Aviso sobre a LGPD

O que o assistente consulta vai para a empresa que o oferece, **fora do Brasil**, e é tratado pelos
termos dela. A organização é a controladora desses dados. A política de privacidade e o termo do Bizu
são modelos: antes de abrir o recurso a clientes, peça um parecer jurídico sobre a transferência
internacional, que segue pendente neste template.
