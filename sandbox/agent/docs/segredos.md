# Segredos do template

Chaves de API que as páginas (e as APIs do agente) enviam a outros serviços, como um CMS ou um CRM, sem que a chave fique no repositório.

## Cadastro

Em `/admin/secrets`, cada segredo tem um **nome** (`VAULT_TOKEN`), o **valor**, uma descrição e os **hosts permitidos** (`vault.exemplo.com`, `*.hubspot.com`).

- O valor é salvo direto no banco de dados do site, sem cifra própria, e **nunca é mostrado de novo** no painel: só os 4 últimos caracteres, quem mudou e quando. Quem tem acesso ao banco na sua conta da Cloudflare consegue lê-lo.
- Substituir o valor cria uma versão nova e invalida o cache das chamadas que usavam o antigo.
- O botão **Testar** faz um GET a um endereço de um host permitido, com o valor num cabeçalho, e mostra só o status.
- A lista **Usados, mas não configurados** mostra os nomes que aparecem em `secret("…")` nas páginas ou nas APIs e ainda não existem.
- Apagar e ver o histórico é para administradores.

## Uso

```jinja
{% set r = fetch("https://vault.exemplo.com/api/posts",
                 headers={"Authorization": "Bearer " ~ secret("VAULT_TOKEN")}) %}
{% if r.ok %}
  {% for post in r.json.items %}<h2>{{ post.title }}</h2>{% endfor %}
{% else %}
  <p>Os posts voltam em instantes.</p>
{% endif %}
```

## Garantias

- `secret()` devolve um valor **opaco**. Dá para juntar com `~`; imprimir, filtrar, comparar ou usar fora de `fetch` é erro, com arquivo e linha.
- `fetch` só abre o valor em `headers`, `query` ou `body`, nunca no endereço. E **recusa** a chamada se o host não estiver na lista do segredo: um template errado não manda a chave para outro lugar.
- Segredo que não existe: `fetch` não chama e devolve `ok: false`, `error: "SECRET_NOT_CONFIGURED"`. Host fora da lista: `error: "SECRET_HOST_NOT_ALLOWED"`.
- Os valores são removidos das mensagens de erro, dos logs e das respostas, mesmo quando a API ecoa o cabeçalho.
- Os segredos do Worker (`CHANCELA_URL`, `CHANCELA_API_KEY`…) não existem para `secret()`.
