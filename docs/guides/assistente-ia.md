# Assistente de chat: ligar e conferir

Como ligar o assistente em uma instalação e o roteiro manual refeito antes de cada versão. O funcionamento está em
`docs/context/tech/34-assistente-chat.md`; provedor, preço e tetos, em `docs/context/tech/33-ia-modelos.md`.

## Ligar

1. No ambiente: `AI_CHAT_ENABLED=true`, `AI_PROVIDERS=openrouter` e `AI_OPENROUTER_API_KEY`. Reinicie.
2. Em `/admin/ia`, cadastre um modelo **com preço** e marque-o como padrão. Sem preço, ele não roda com a chave da plataforma.
3. Em `/admin/planos`, o plano precisa de `ai_chat` nos recursos e de `ai_messages_month` nos limites. Limite vazio é zero.
4. O owner liga em `/app/configuracoes/ia`: lê o termo, aceita e informa a senha.
5. Cada pessoa aceita o aviso na primeira abertura (`Ctrl+J` ou o botão na barra superior).

As instruções do owner podem piorar as respostas, nunca dar poder: não ponha nelas senha nem dado sigiloso, porque o
assistente pode repeti-las.

## Raciocínio e tempo de resposta

A meta é o primeiro texto em até 3 segundos. Ela vale quando o modelo **não raciocina**: raciocinando, ele fica em silêncio
antes de escrever, e a tela mostra "Pensando…". A capacidade "Raciocínio" em `/admin/ia` não liga o raciocínio: manda o
provedor usar esforço baixo. Sem ela, vale o padrão do modelo, que pode raciocinar por conta própria.

## Roteiro da fase AC2

Rodado em 2026-12-25, build de produção atrás do `docker/caddy/Caddyfile`, OpenRouter com `openai/gpt-6-luna`.

| Passo | Resultado |
|---|---|
| 1. `AI_CHAT_ENABLED` fora: rotas em 404 e `/api/me` sem `ai` | passou |
| 2. Provedor com chave e modelo com preço em `/admin/ia` | passou |
| 3. Owner liga com o termo (sem ele, recusado); membro aceita o aviso; resposta em streaming, sem compressão | passou (307 pedaços em 5,5 s) |
| 4. Fechar ou recarregar no meio e reabrir: completa. Parar, pelo botão e por Esc: "Resposta interrompida" | passou |
| 5. Outra pessoa, inclusive o owner: não lista, e o endereço é 404 | passou |
| 6. Último lugar da cota passa, o seguinte é recusado com motivo. Em somente leitura: lê, não envia, apaga e desliga | passou |

Tempo até o primeiro texto, em milissegundos, medido por um script através do Caddy, 8 perguntas curtas por linha:

| Capacidade "Raciocínio" | Mediana | Pior | Acima de 3 s |
|---|---|---|---|
| desmarcada (padrão do modelo) | 821 | 3.681 | 2 de 8 |
| marcada (esforço baixo) | 882 | 3.389 | 1 de 8 |

As três acima da meta foram a mesma pergunta, uma conta de margem, em que o modelo raciocinou. Um texto de 500 palavras levou
5,3 s até a primeira palavra. São poucas amostras, de um modelo só: refaça a medida ao trocar o modelo padrão.

## Roteiro da fase AC7 (chave própria)

Rodado em 2026-12-25, servidor de desenvolvimento, OpenRouter com `openai/gpt-6-luna` **sem preço** no catálogo e uma chave de
plataforma falsa, para provar que ela não é usada.

| Passo | Resultado |
|---|---|
| 1. Membro lê ou grava chave: 403. Senha errada: 403. Chave que o provedor recusa: 422, nada gravado | passou |
| 2. Owner grava a chave: a resposta traz só os quatro últimos caracteres; o modelo sem preço passa a responder | passou |
| 3. Conversa com a chave própria: uso com origem `tenant`, cota do mês em 0 | passou |
| 4. Chave recusada no meio do uso: erro no envio, linha marcada como recusada, sem usar a da plataforma | passou (troca simulada no banco por uma chave inválida, sem revogar a real) |
| 5. O membro vê "recusada, avise o responsável"; o owner vê o link para trocar e o aviso em `/app/configuracoes/ia` | passou |
| 6. Remover a chave pela tela: a linha some e volta a valer a da plataforma | passou |
| 7. A chave não aparece no log do servidor, na auditoria, nas tabelas de IA nem nas respostas da API | passou |
