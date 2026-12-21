# Personalizar (custom.ts)

`sandbox/custom.ts` é o único lugar de código do seu site. O update nunca mexe nele, e a interface dele só cresce.

```ts
import { defineCustom } from "./core/extend.ts";

export default defineCustom({
  // Rotas extras: uma API do site, um webhook, um redirecionamento.
  routes({ route, databases, http, secrets }) {
    route("GET", "/api/ola", () => Response.json({ ola: "mundo" }));
  },
  // Filtros novos: {{ 1234.5 | brl }} → R$ 1.234,50
  filters: {
    brl: (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0),
  },
  // Valores e funções globais da engine: {{ telefone }}, {{ saudacao("Ana") }}
  globals: {
    telefone: "(11) 4000-0000",
    saudacao: (nome) => `Olá, ${nome}!`,
  },
  // Antes de cada página: acrescente variáveis.
  beforeRender(request, vars) {
    vars.campanha = new URL(request.url).searchParams.get("utm_campaign");
  },
});
```

## Regras

- As rotas de `custom.ts` vencem os arquivos de `site/`, nunca as rotas reservadas do core (`/admin`, `/api/agent`, `/_core`, `/label`).
- Toda rota, inclusive as suas, conta nos acessos.
- `databases`, `http` e `secrets` são os do Redoma. Os segredos do Worker se configuram com `npm run secret set NOME` (veja [Começar](/docs/comecar)).
- Filtros recebem o valor e os argumentos; funções globais recebem os argumentos e, por último, os nomeados num objeto.
