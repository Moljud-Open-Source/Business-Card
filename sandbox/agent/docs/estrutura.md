# Estrutura de pastas

O que é do template (substituído a cada update) e o que é do seu site (nunca tocado).

```
redoma/, deps/        [template] motor e contrato do Redoma
scripts/              [template] site:build, update, site:blank, agent:eval
examples/             [template] exemplos para copiar
sandbox/
  core/               [template] todo o código do produto
  main.ts             [site] 3 linhas: liga o core e o custom.ts
  custom.ts           [site] rotas extras, filtros e globais da engine
  env.json            [site] quais variáveis de ambiente o site tem
  site.gen.json       [site, gerado] o conteúdo de site/, agent/ e env.json
  public/
    label/            [site] a marca: label.json, theme.css, logos, favicon
    assets/           [site] imagens, fontes e PDFs, servidos como estão
  site/               [site] as páginas, todas passam pela engine
  agent/              [site] o que o agente público lê
    README.md         as instruções do agente (system prompt)
    docs/*.md         a documentação: fonte das páginas /docs e do agente
```

## site/

Cada arquivo vira uma rota:

| Arquivo | Rota |
|---|---|
| `index.html` | `/` |
| `sobre.html` | `/sobre` |
| `docs/index.html` | `/docs` |
| `docs/[slug].html` | `/docs/:slug` (qualquer nome) |
| `css/main.css` | `/css/main.css` |
| `sitemap.xml` | `/sitemap.xml` |

Arquivos e pastas que começam com `_` (`_layouts/`, `_partials/`) não viram rota: servem para `extends`, `include` e `import`. Um nome fixo vence um parâmetro: `docs/engine.html` atende `/docs/engine` mesmo existindo `docs/[slug].html`.

Endereços com `/` no fim e com `.html` são redirecionados para a forma limpa. `404.html`, se existir, é a página de "não encontrado".

Caminhos reservados ao core: `/admin`, `/api`, `/label` e `/_core`. Não crie `site/admin/`, `site/api/`, `site/label/` nem `site/_core/`; o `site:build` recusa.

## public/

Servido antes do código, como está: não passa pela engine nem conta no analytics. Ponha aqui o que é binário (imagens, fontes, PDFs) em `public/assets/`.

## O manifesto

O Worker não tem sistema de arquivos. `npm run site:build` empacota `site/`, `agent/` e `env.json` em `sandbox/site.gen.json`. O `npm run dev` e o `npm run test` fazem isso sozinhos; o `npm run deploy` recusa publicar com o manifesto desatualizado. Commite o `site.gen.json`.

Limites: 1 MB por arquivo e 20 MB no total, só texto (UTF-8).

## A marca

`sandbox/public/label/label.json` tem o nome e os logos; `theme.css`, as cores e fontes. O painel e o widget do agente usam essa marca. Nos templates, `{{ label.name }}`, `{{ label.logo }}`.
