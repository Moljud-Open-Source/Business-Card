<div align="center">

<img src="sandbox/public/label/logo.svg" alt="Moljud" height="48">

# Business-Card

**Sites institucionais com painel, estatísticas e um agente de IA, prontos para publicar.**<br>
Um template da Moljud, feito com [Redoma](https://github.com/Moljud-Open-Source/Redoma), para Cloudflare Workers e Linux.

</div>

## O que vem pronto

| Peça | Onde | O que faz |
|---|---|---|
| Páginas | `sandbox/site/` | HTML com uma linguagem de templates (um subconjunto do Jinja): `extends`, `include`, macros, laços, filtros, `markdown`. As rotas saem dos nomes dos arquivos, inclusive `docs/[slug].html`. |
| Painel | `/admin` | Login pela Chancela. Visitas por dia e hora, origens, caminhos, lista de acessos com filtros e CSV, cache, segredos, configurações do agente. Em português, inglês e espanhol. |
| Estatísticas | automático | Cada requisição conta como acesso. Um banco por dia, agregados à parte, retenção configurável (90 dias por padrão). |
| Agente | `sandbox/agent/` | Um chat público que responde com base na sua documentação, com limites de tokens, Turnstile, sessão assinada, limites por minuto e hora e bloqueio de faixas de IP. Pode chamar APIs que você cadastra no painel. |
| Atualizações | `sync/` | `node sync/business-card.ts` traz a versão nova do núcleo. O arquivo lista tudo o que a atualização escreve; ela mostra o que muda e roda os testes antes de você publicar. |

Este repositório também é o site do produto: as páginas em `sandbox/site/` e a documentação em `sandbox/agent/docs/` são as que aparecem no ar, e o agente responde com elas.

## Começar

Precisa de Node 22.18 ou mais novo.

```bash
npm install
```

```bash
npm run dev
```

Abra o endereço que aparecer (normalmente http://localhost:3000). Edite os arquivos de `sandbox/site/` e recarregue a página.

Para começar com um site vazio em vez do site do produto:

```bash
npm run site:blank
```

O passo a passo completo, inclusive a configuração da Chancela e dos segredos, está em [`sandbox/agent/docs/comecar.md`](sandbox/agent/docs/comecar.md).

## Segredos que o painel e o agente usam

| Nome | Para quê |
|---|---|
| `CHANCELA_URL` | Endereço da Chancela, que faz o login do painel. |
| `CHANCELA_API_KEY` | Chave da Chancela para conferir quem entra. |
| `MASTER_KEY` | Cifra as chaves dos modelos e os segredos do template. Guarde uma cópia: sem ela, o que foi cifrado não volta. |
| `PUBLIC_ORIGIN` | Opcional: o endereço público do site, quando ele fica atrás de outro domínio. |

Na sua máquina: `npm run secret set NOME` (o valor é digitado num campo escondido). Se você publica pelo Git conectado no Cloudflare, cadastre também no painel do Cloudflare: Workers & Pages → o Worker → Settings → Variables and Secrets → Add, tipo "Secret".

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor local; refaz o site quando `site/` ou `agent/` muda. |
| `npm run test` | Confere tipos, traduções e roda os testes. |
| `npm run deploy` | Publica no Cloudflare. |
| `node sync/business-card.ts` | Atualiza o núcleo do Business-Card (duas etapas, com testes). Com `--commit`, commita o resultado. |
| `node sync/redoma.ts` | Atualiza só o motor Redoma. |
| `npm run site:blank` | Troca o site do produto por um site vazio. |
| `npm run agent:eval` | Faz ao agente as perguntas de `sandbox/agent/eval.md`. |
| `npm run restrict` | Impede um agente de IA de editar o núcleo (`redoma/`, `deps/`, `sandbox/core/`, `scripts/`). |

Os demais comandos (serviço no Linux, watcher) estão no manual do Redoma, em [`redoma/README.md`](redoma/README.md).

## O que é de quem

| Pasta | De quem |
|---|---|
| `sandbox/site/`, `sandbox/agent/`, `sandbox/public/label/` | Seus. Uma atualização nunca mexe neles. |
| `sync/` | Sua. Os scripts de atualização e de onde cada um baixa (`sync/sources.ts`). |
| `sandbox/core/`, `scripts/`, `examples/` | Do Business-Card. `node sync/business-card.ts` substitui. |
| `redoma/`, `deps/` | Do Redoma, por dentro do Business-Card. |

## Licença

Código sob a licença MIT ([LICENSE](LICENSE)). O nome e a marca Moljud têm regras próprias: [LICENSE-BRAND.md](LICENSE-BRAND.md). Para usar a sua marca, troque os arquivos de `sandbox/public/label/`.
