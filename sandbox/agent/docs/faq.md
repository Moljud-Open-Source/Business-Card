# Perguntas frequentes

## O painel mostra "Falta configurar o acesso"

Faltam `CHANCELA_URL` ou `CHANCELA_API_KEY`, ou o Chancela recusou o endereço. A página diz qual. Veja [Começar](/docs/comecar).

## Entrei, mas aparece "Sem acesso"

Sua conta do Chancela não tem `readAll` nem `writeAll` neste app. Peça a um administrador.

## O agente não aparece no site

Ele só aparece ligado e com um modelo cadastrado (`/admin/agent/models`). Confira se o layout inclui `_partials/agent-widget.html`.

## O que acontece quando o limite de tokens estoura?

O visitante recebe a mensagem de limite (editável em `/admin/agent/messages`) e a API responde 429 com `Retry-After`, o tempo até a meia-noite no fuso do painel. Os contadores recomeçam no dia seguinte.

## Uma página mostra erro 500

No `npm run dev`, a mensagem diz o arquivo e a linha do template. Publicado, só aparece o 500; a mensagem fica nos logs da Cloudflare.

## Posso usar uma API que pede chave numa página?

Sim: declare a variável em `sandbox/env.json`, publique, preencha a chave em **Variáveis de ambiente** (`/admin/env`) e use `env.NOME` dentro de `fetch`, sem imprimir a chave na página. Veja [Variáveis de ambiente](/docs/variaveis).

## Onde ponho imagens?

Em `sandbox/public/assets/`. São servidas como estão, sem passar pela engine. Ex.: `<img src="/assets/foto.jpg">`.

## Como faço uma página com rota dinâmica?

Crie um arquivo com o parâmetro entre colchetes, como `site/eventos/[id].html`. Ele atende `/eventos/qualquer-coisa`, e o valor chega em `{{ request.params.id }}`. Use `not_found()` quando o valor não existir. Veja [Estrutura](/docs/estrutura).

## Como troco a marca?

Troque os arquivos de `sandbox/public/label/`. O código é MIT; a marca Moljud não. Veja `LICENSE-BRAND.md`.

## Como volto atrás num update?

Antes de commitar: `git checkout -- . && git clean -fd redoma deps scripts sandbox/core examples`. Depois de commitar: `git revert` do commit.
