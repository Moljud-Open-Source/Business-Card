# Template engine

Um subconjunto do Jinja que roda no servidor. Toda página de `site/` passa por ela. Não usa `eval` nem `new Function`: é interpretada.

## Saída e escape

`{{ expressão }}` imprime. Em `.html`, `.xml` e `.svg` o texto é escapado (`<` vira `&#60;`). Para imprimir HTML confiável, use `| safe`. Em `.css`, `.js`, `.txt` e `.json` nada é escapado.

Comentários: `{# não aparece #}`. Um `-` encosta no texto vizinho e remove os espaços: `{%- if x -%}`. `{% raw %}…{% endraw %}` mostra o código sem interpretar.

## Expressões

Números, textos entre aspas, listas `[1, 2]`, dicionários `{"a": 1}`, `true`, `false`, `none`. Operadores: `+ - * / // % **`, `~` (junta textos), `== != < > <= >=`, `and or not`, `in`, `not in`, e `a if cond else b`.

Atributos com `.` ou `[ ]`: `pagina.titulo`, `itens[0]`, `d["chave"]`. Textos têm `upper()`, `lower()`, `strip()`, `startswith()`, `endswith()`, `split()`, `replace()`; dicionários têm `items()`, `keys()`, `values()`, `get()`.

Testes com `is`: `defined`, `undefined`, `none`, `true`, `false`, `odd`, `even`, `divisibleby(n)`, `string`, `number`. Ex.: `{% if x is defined %}`.

## Tags

- `{% if %}`, `{% elif %}`, `{% else %}`, `{% endif %}`.
- `{% for item in lista %}…{% else %}(vazio){% endfor %}`, com `loop.index`, `loop.index0`, `loop.first`, `loop.last`, `loop.length`, `loop.revindex`. Desempacota pares: `{% for chave, valor in d.items() %}`.
- `{% set x = 1 %}` e o bloco `{% set texto %}…{% endset %}`.
- `{% include "_partials/menu.html" %}`.
- `{% extends "_layouts/base.html" %}` com `{% block nome %}…{% endblock %}`; dentro de um bloco, `{{ super() }}` traz o conteúdo do pai.
- `{% macro card(titulo, texto="") %}…{% endmacro %}`, `{% import "_macros.html" as m %}` e `{% from "_macros.html" import card %}`.

## Filtros

`escape` (`e`), `safe`, `upper`, `lower`, `title`, `capitalize`, `trim`, `default(x)` (`d`), `length` (`count`), `join(sep)`, `first`, `last`, `sort` (`reverse=true`, `attribute="campo"`), `reverse`, `slice(a, b)`, `date(formato)`, `json`, `tojson`, `urlencode`, `truncate(n)`, `replace(a, b)`, `markdown`, `int`, `float`, `abs`, `round(n)`, `list`, `sum`, `min`, `max`, `unique`, `map(attribute="campo")`, `selectattr("campo")`, `striptags`, `wordcount`, `indent(n)`.

`date` usa o fuso de Brasília e os códigos do `strftime`: `{{ now() | date("%d/%m/%Y %H:%M") }}`. `%B` e `%A` saem em português.

`markdown` aceita títulos (com âncoras), parágrafos, ênfase, links, listas, citações, código e tabelas. HTML cru dentro do markdown é escapado.

## Funções e variáveis globais

- `request`: `path`, `url`, `method`, `params` (das rotas `[param]`), `query`, `headers` (sem cookies nem credenciais), `origin`.
- `label`: os dados de `public/label/label.json`.
- `version`: a versão do Business-Card.
- `files(glob, pasta="site")`: lista arquivos do manifesto; cada um tem `path`, `name`, `stem`. Ex.: `files("docs/*.md", "agent")`.
- `read(caminho)`: o texto de um arquivo de `agent/` (ou `none`). Assim as páginas de documentação usam os mesmos arquivos do agente.
- `headings(texto)`: os títulos de um markdown (`level`, `text`, `id`), para montar índices.
- `fetch(url, method="GET", headers={}, body=none, query={})`: chama uma API e devolve `status`, `ok`, `json`, `text`. Usa o cache do painel. Veja [Cache](/docs/cache).
- `env.NOME`: o valor de uma variável declarada em `sandbox/env.json` e preenchida no painel; vazio se não tem valor nem padrão. Veja [Variáveis de ambiente](/docs/variaveis).
- `now()`: a data e hora atual.
- `not_found()`: responde 404 com a página `404.html` (ex.: um documento que não existe).

## Limites

Até 10 níveis de `include`/`extends`, 40 `fetch` por página, 200 mil voltas de laço e 8 MB de saída. Um erro mostra o arquivo e a linha no `npm run dev` e nos testes; publicado, a resposta é um 500 genérico.

Veja exemplos rodando de verdade em [/docs/engine](/docs/engine).
