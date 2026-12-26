# Agentes: roteiro manual executado

Passos de `spec-plano.md`, com provedor real, na tela, conduzidos por automação do navegador. Cada fase acrescenta os seus.

## AG2, 2026-12-26

OpenRouter, `openai/gpt-6-luna`; banco de desenvolvimento, organização de exemplo. Sete execuções,
US$ 0,0013 no total.

| Passo | O que se viu | Resultado |
|---|---|---|
| 4 | Teste do rascunho: buscou clientes, dois passos, tokens, custo e tempo do primeiro pedaço. "O que vai ao modelo" mostra as instruções montadas e as ferramentas. Lado a lado com raciocínio diferente. "Parar" no meio da resposta: situação "Parada", consumo cobrado | passou |
| 5 | Publicação com o resumo do que mudou; versão 1 ativa. A meta de 10 minutos para uma pessoa **não foi medida**: os cliques foram feitos por automação | passou |
| 6 | Rascunho mudado e a versão 1 seguiu ativa; versão 2 publicada; v1 e v2 lado a lado responderam cada uma pela sua instrução; "Voltar a esta" levou a v1 ao rascunho, com a v2 ativa | passou |
| 7 | Papel só com `agent:read` e `agent:manage`: nenhuma ferramenta vai ao modelo, e a resposta diz que não consulta nem altera. O conteúdo da execução de outra pessoa fica oculto | passou |
| 19 | Somente leitura: botão de teste desligado com o motivo, rota responde 403 `TENANT_READ_ONLY`, nenhum uso novo registrado; "Desligar tudo" funciona | passou |

Computador (passos 4 a 7 e 19) e celular, 375 px de largura: editor, teste, "Parar", lista e detalhe,
sem rolagem lateral.

**Limite do passo 7:** na data, o catálogo só tinha ferramentas de leitura, então o papel testado foi sem
`customer:read`. O caso "lê, mas não edita" fica para a AG3. As escritas chegaram com a M5 e, no teste, só simulam (`tests/db/agent-writes.test.ts`).

## EV1, 2026-12-26

OpenRouter, `openai/gpt-6-luna`; banco próprio, organização de exemplo. Três execuções, US$ 0,0003 no total.

| Passo | O que se viu | Resultado |
|---|---|---|
| 13 | Três exemplos cadastrados, um deles com CPF de teste (o aviso de dado pessoal apareceu no formulário e no cartão). Dois aprovados: "O que vai ao modelo" traz só os dois, no bloco `<exemplos>`, e o rascunho fica fora. A resposta seguiu o fecho dos exemplos. "Virar exemplo" num turno do teste criou rascunho com origem `playground`. As três execuções gravaram o mesmo `examples_hash` | passou |

Computador e, na aba Exemplos, 375 px de largura sem rolagem lateral.

**Visto no passo:** perguntado sobre horário ou convênio que só aparecem nos exemplos, o modelo disse que
não consegue consultar. É o esperado (o bloco declara os fatos dos exemplos ilustrativos): quem quiser que o
agente saiba o horário escreve nas instruções ou usa a base de conhecimento.
