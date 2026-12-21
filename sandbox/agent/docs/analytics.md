# Acessos (analytics)

Toda requisição que chega ao Worker vira um acesso: páginas, erros 404 e 500, chamadas da API do agente (inclusive as recusadas com 429), o próprio painel e robôs. Nada é descartado; os filtros separam o que interessa.

O que fica em `sandbox/public/` é servido antes do Worker e não conta.

## O que é guardado

Para cada acesso: data e hora, rota (ex.: `/docs/:slug`) e caminho, IP, método, status, tipo (`site`, `api`, `admin`), navegador, se parece robô, o e-mail de quem estava no painel, a origem (referer), o país, a duração e, nas recusas, o motivo (`rate_limit`, `session`, `blocked`…).

## Como é guardado

- Um banco por dia, `views-AAAA-MM-DD`, com os acessos detalhados.
- Os totais por hora, por rota, por país e por origem ficam no banco `stats`. O painel lê só esses totais.
- O "dia" segue o fuso configurado (padrão: São Paulo).

## Retenção

Os acessos detalhados ficam 90 dias (administradores mudam em Configurações). Uma tarefa de hora em hora:

1. conta os visitantes distintos de cada dia passado e guarda em `stats`;
2. apaga os bancos de dias além da retenção.

Os totais e os visitantes por dia continuam no painel depois que o detalhe some.

## Exportar

Em **Acessos**, **Exportar CSV** baixa os acessos filtrados, montados em blocos, sem limite de tamanho da página. Textos que começam com `=`, `+`, `-` ou `@` ganham um `'` na frente para não virarem fórmula na planilha.
