# Começar

Do repositório template ao site publicado, em quatro passos: criar o repositório, ligar o Chancela, configurar os segredos e publicar.

## 1. Criar o repositório

No GitHub, abra [Moljud-Open-Source/Business-Card](https://github.com/Moljud-Open-Source/Business-Card) e clique em **Use this template**. O repositório novo é o seu site: ele traz o código do produto (`sandbox/core/`), o motor (`redoma/`, `deps/`) e um site de exemplo, que é o próprio site do Business-Card.

No seu computador:

```bash
npm install
npm run dev
```

O site abre em `http://localhost:8787`. Edite `sandbox/site/` e `sandbox/agent/`: a página recarrega com as mudanças.

Para começar do zero, sem o site de exemplo, rode `npm run site:blank`. Ele troca `site/` e `agent/` por um esqueleto mínimo.

## 2. Ligar o Chancela

O painel (`/admin`) só abre para quem o [Chancela](https://github.com/Moljud-Open-Source/Chancela) autoriza. Não há tela de login própria.

1. No Chancela, cadastre um app com o endereço do site (por exemplo `https://www.minhainstituicao.org`).
2. Gere a chave de API do app (`chk_…`).
3. Dê às pessoas a permissão `readAll` (ver) ou `writeAll` (mudar). Administradores do app no Chancela podem tudo.

Veja [Painel (backoffice)](/docs/backoffice) para o que cada permissão permite.

## 3. Configurar os segredos do Worker

São quatro, configurados fora do código:

| Nome | Obrigatório | Para quê |
|---|---|---|
| `CHANCELA_URL` | sim | endereço do seu Chancela |
| `CHANCELA_API_KEY` | sim | a chave `chk_…` do app |
| `MASTER_KEY` | sim | 32 bytes aleatórios em base64; cifra as chaves dos modelos e os segredos do template |
| `PUBLIC_ORIGIN` | não | o endereço público, quando um domínio só encaminha para o Worker |

Para gerar a `MASTER_KEY`: `openssl rand -base64 32`.

No seu computador, para cada um: `npm run secret set NOME` e digite o valor no campo oculto. Se você publica pelo Git (Cloudflare ligado ao GitHub), crie também no painel da Cloudflare: **Workers & Pages → o Worker → Settings → Variables and Secrets → Add**, tipo **Secret**.

Nunca coloque esses valores no repositório nem em templates. Os templates não enxergam os segredos do Worker.

## 4. Publicar

Com o Cloudflare ligado ao repositório, cada push na branch principal publica o site. Pelo terminal, `npm run deploy` faz o mesmo.

Antes de publicar, `npm run test` confere tudo: tipos, testes, o manifesto do site e as traduções do painel.

## Depois

- Troque a marca em `sandbox/public/label/` (nome, logos, cores). Veja [Estrutura](/docs/estrutura).
- Configure o agente em `/admin/agent`. Veja [Agente](/docs/agente).
- Receba versões novas do produto com `node sync/business-card.ts`. Veja [Updates](/docs/updates).
