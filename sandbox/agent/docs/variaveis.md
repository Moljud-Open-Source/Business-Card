# Variáveis de ambiente

Valores que entram no lugar de `{{ env.NOME }}` nas páginas do site e nas APIs do agente: o endereço de uma API, uma chave, um telefone, o nome de uma campanha.

São duas partes. O repositório decide **quais** variáveis existem, em `sandbox/env.json`. O painel guarda o **valor** de cada uma, em `/admin/env`. Assim dá para trocar um valor sem publicar de novo, e ninguém cria no painel um nome que o site não conhece.

## Declarar: sandbox/env.json

```json
{
  "API_URL": { "description": "Endereço da API de eventos", "type": "url" },
  "API_KEY": { "description": "Chave da API de eventos" },
  "TELEFONE": { "description": "Telefone do rodapé", "default": "(11) 4000-0000" },
  "TEMA": { "description": "Cores da página inicial", "options": ["claro", "escuro"], "default": "claro" }
}
```

O nome usa maiúsculas, números e `_`, e começa por letra. Todos os campos são opcionais:

| Campo | Para quê |
|---|---|
| `description` | Explica a variável a quem preenche o valor no painel. |
| `type` | `"text"` (o padrão), `"url"` (`http://` ou `https://`) ou `"number"` (como `10` ou `2.5`). |
| `options` | Lista dos únicos valores aceitos. O painel mostra um seletor. |
| `default` | O valor enquanto ninguém preenche outro. Sempre um texto entre aspas. |

- O `env.json` fica no repositório: nunca ponha uma chave em `default`.
- O `npm run site:build` (que o `dev` e o `test` rodam sozinhos) confere o arquivo e recusa uma página que use um `env.NOME` não declarado.
- Uma variável nova aparece no painel depois de publicar.

## Preencher: /admin/env

O painel lista as variáveis do `env.json` e mostra quais estão com o padrão ou sem valor.

- Quem tem `writeAll` vê e muda os valores. Quem só tem `readAll` vê os nomes, não os valores.
- Um valor que a declaração não aceita é recusado.
- Apagar um valor e ver o histórico (quem preencheu, mudou ou apagou) é para administradores. Sem o valor, volta a valer o `default`.
- Uma mudança aparece no site em até 10 segundos.
- Se um nome sai do `env.json`, o valor salvo deixa de ser usado e aparece em **Fora do env.json**, onde um administrador pode apagá-lo. A mesma lista mostra os nomes que uma API usa e que não foram declarados.
- Se a declaração muda e o valor salvo não serve mais, vale o `default`, e o painel avisa.

## Nas páginas

```jinja
<a href="tel:{{ env.TELEFONE }}">{{ env.TELEFONE }}</a>

{% set r = fetch(env.API_URL ~ "/posts",
                 headers={"Authorization": "Bearer " ~ env.API_KEY}) %}
{% if r.ok %}
  {% for post in r.json["items"] %}<h2>{{ post.title }}</h2>{% endfor %}
{% endif %}
```

- `env.NOME` é um texto comum: imprima, compare, filtre ou junte com `~`. Vale em qualquer arquivo de `site/`, inclusive `.css`, `.js`, macros e `include`.
- Uma variável sem valor e sem `default` é vazia: teste com `{% if env.TELEFONE %}`. Um número também chega como texto; para contas, use `{{ env.MAXIMO | int }}`.
- Se o endereço de um `fetch` ficar inválido porque a variável está vazia, a página abre e o resultado traz `ok: false`, `error: "FETCH_BAD_URL"`.

## Nas APIs do agente

Declare a variável no `env.json` e, em `/admin/agent/apis`, escreva `{{ env.NOME }}` no **endereço**, nos **parâmetros fixos** ou nos **cabeçalhos**:

- endereço: `{{ env.API_URL }}/v1`
- cabeçalhos: `{"Authorization": "Bearer {{ env.API_KEY }}"}`

Se faltar o valor de uma variável, ou se ela não estiver declarada, a API não é chamada, e a lista de APIs avisa. O agente nunca vê os valores. Se a API devolver um que pareça chave (12 caracteres ou mais, sem espaços), ele é trocado por `[hidden]`.

## Cuidado com chaves

- O que você imprime numa página fica público. Uma chave só deve ir dentro de `fetch`, nunca em `{{ env.API_KEY }}` solto na página.
- Os valores ficam no banco de dados do site, sem cifra própria. Quem tem acesso ao banco na sua conta da Cloudflare consegue lê-los.
- Os segredos do Worker (`CHANCELA_URL`, `CHANCELA_API_KEY`…) são outra coisa: não ficam nesta página e não existem em `env`. Veja [Começar](/docs/comecar).
