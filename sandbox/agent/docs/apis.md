# APIs do agente

APIs que o agente pode consultar para responder, como estoque, agenda ou a versão mais nova de um produto. Cadastre em `/admin/agent/apis`.

## Cadastro

- **Nome**: como o agente chama a API (`latest_version`). Minúsculas, números e `_`.
- **Descrição**: o que ela responde e quando usar. O agente decide por este texto, então seja claro.
- **Endereço**: a URL base. Pode usar variáveis declaradas em `sandbox/env.json`: `{{ env.API_URL }}/v1`.
- **Caminhos permitidos**: os trechos que o agente pode acrescentar, com marcadores, ex.: `["/produtos/{id}"]`. Vazio: só o endereço.
- **Parâmetros permitidos**: os de query que o agente pode preencher, ex.: `[{"name": "q", "description": "busca", "required": true}]`.
- **Parâmetros fixos** e **cabeçalhos**: sempre enviados. Também aceitam `{{ env.NOME }}`. Veja [Variáveis de ambiente](/docs/variaveis).
- **Limites**: tempo, tamanho máximo da resposta, chamadas por pergunta e cache.

## Garantias

- O agente nunca escreve um endereço: ele escolhe uma API cadastrada e ligada, um caminho permitido e parâmetros permitidos. O endereço é montado pelo painel.
- Caminhos com `..`, `?`, `#`, barras codificadas ou outro host são recusados.
- Por padrão a API é só **GET**. Outros métodos exigem marcar **Permite escrita**.
- Endereços privados ou locais (`localhost`, `10.x`, `192.168.x`, `169.254.x`…) são recusados.
- Redirecionamentos só são seguidos no mesmo host. Os cabeçalhos nunca seguem para outro lugar.
- A resposta é cortada no tamanho máximo. Valores de variáveis que pareçam chaves e que a API devolver são trocados por `[hidden]`.
- Cada chamada conta em **Chamadas (falhas)** na lista.

O botão **Testar** chama a API pelo painel e mostra a resposta.

## O exemplo

O site de exemplo vem com `latest_version`: um GET nas releases do GitHub do Business-Card, sem chave, com cache de 1 hora. Com ela o agente responde "qual é a versão atual?". Pode ser apagada.
