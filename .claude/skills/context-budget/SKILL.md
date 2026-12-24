---
name: context-budget
description: Mede o contexto sempre carregado e aponta o que está pesado.
---

1. Rode `npm run context:budget`. Não some bytes à mão: o script é a medida.
2. Leia o relatório: o fixo, as maiores rules e cargas por arquivo e os tetos marcados com
   `aviso` ou `FALHA`. Os números e o motivo de cada teto estão em `docs/context/orcamento.json`.
3. Sugira cortes nesta ordem: **mover** (explicação, lista de arquivos ou história vai para o
   arquivo de domínio), **dividir** (rule de dois subdomínios vira duas) e só então **subir o
   teto** (número, `motivo` e uma linha em `docs/context/contexto-medicoes.md`). Não altere
   arquivos sem pedido.
