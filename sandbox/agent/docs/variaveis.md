# Variáveis de ambiente

Valores que você cadastra no painel e que entram no lugar de `{{ env.NOME }}` nas páginas do site e nas APIs do agente: o endereço de uma API, uma chave, um telefone, o nome de uma campanha. Assim dá para trocá-los sem mexer no código nem publicar de novo.

## Cadastro

Em `/admin/env`, cada variável tem um **nome** (`API_URL`: maiúsculas, números e `_`), um **valor** e uma descrição.

- Quem tem `writeAll` vê, cria e muda os valores. Quem só tem `readAll` vê os nomes, não os valores.
- A lista **Usadas, mas não configuradas** mostra os nomes que aparecem em `env.NOME` nas páginas ou nas APIs e ainda não existem.
- Apagar e ver o histórico (quem criou, mudou ou apagou) é para administradores.
- Uma mudança aparece no site em até 10 segundos.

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
- Uma variável que não existe é vazia. Para um valor reserva: `{{ env.TELEFONE | default("(11) 4000-0000") }}`.
- Se o endereço de um `fetch` ficar inválido porque falta a variável, a página abre e o resultado traz `ok: false`, `error: "FETCH_BAD_URL"`.

## Nas APIs do agente

Em `/admin/agent/apis`, escreva `{{ env.NOME }}` no **endereço**, nos **parâmetros fixos** ou nos **cabeçalhos**:

- endereço: `{{ env.API_URL }}/v1`
- cabeçalhos: `{"Authorization": "Bearer {{ env.API_KEY }}"}`

Se faltar uma variável, a API não é chamada, e a lista de APIs avisa. O agente nunca vê os valores. Se a API devolver um que pareça chave (12 caracteres ou mais, sem espaços), ele é trocado por `[hidden]`.

## Cuidado com chaves

- O que você imprime numa página fica público. Uma chave só deve ir dentro de `fetch`, nunca em `{{ env.API_KEY }}` solto na página.
- Os valores ficam no banco de dados do site, sem cifra própria. Quem tem acesso ao banco na sua conta da Cloudflare consegue lê-los.
- Os segredos do Worker (`CHANCELA_URL`, `CHANCELA_API_KEY`…) são outra coisa: não ficam nesta página e não existem em `env`. Veja [Começar](/docs/comecar).
