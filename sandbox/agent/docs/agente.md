# Agente

Um assistente de IA para os visitantes, num chat flutuante em todas as páginas. Ele responde com base nos arquivos de `sandbox/agent/` e, se você quiser, em APIs cadastradas no painel.

## Ligar

1. Configure a `MASTER_KEY` (veja [Começar](/docs/comecar)): as chaves dos modelos são guardadas cifradas com ela.
2. Em `/admin/agent`, cadastre o **modelo principal**: o tipo (Anthropic ou compatível com OpenAI), o endereço da API, o nome do modelo e a chave. A chave nunca é mostrada de novo, só os 4 últimos caracteres.
3. Opcional: um **modelo reserva**. Se o principal falhar (fora do ar, erro 5xx, 429, tempo esgotado ou recusa), o reserva responde.
4. Marque **Agente ligado no site**.
5. Em `/admin/agent/abuse`, cadastre as chaves do Cloudflare Turnstile. Sem elas, só funciona em `localhost` (com as chaves de teste da Cloudflare).

O chat aparece por `site/_partials/agent-widget.html`, incluído no layout. Apague o include para tirar o chat. Em outro site, use `<script src="https://seu-site/_core/widget.js" defer></script>` e libere a origem em **Proteção**.

## O que ele lê

- `agent/README.md`: as instruções (o system prompt). Diga quem ele é, sobre o que responde e como.
- Os outros arquivos de `agent/`, com as ferramentas `list_files` e `read_file`. Aqui, `agent/docs/*.md` são também as páginas `/docs`: uma fonte só para o site e o agente.
- As APIs de `/admin/agent/apis`, com a ferramenta `call_api`. Veja [APIs do agente](/docs/apis).

Ele não lê `site/`, os segredos nem as configurações.

## Limites de uso

- **Tokens por dia, para todos** e **por IP**. Antes de cada chamada ao modelo, o máximo que ela pode gastar é reservado; depois, a reserva é acertada pelo uso real. Assim chamadas simultâneas não passam do limite juntas. O dia segue o fuso do painel.
- **Rodadas de ferramentas** por pergunta, **histórico** enviado ao modelo (mensagens e caracteres) e **caracteres por leitura** de arquivo.

Quando um limite estoura, o visitante recebe a mensagem de limite (editável por idioma) e o status 429 com `Retry-After`.

## Proteção contra abuso

Em `/admin/agent/abuse`:

- **Turnstile**: o widget resolve o desafio uma vez e recebe um token de sessão assinado, preso ao IP e com validade (30 minutos por padrão). Sem token válido, a resposta é 401.
- **Perguntas por minuto e por hora**, por IP: além disso, 429.
- **Tamanho**: caracteres por mensagem, do histórico e número de mensagens. Acima, 413.
- **Origens**: só o próprio site e as origens listadas podem chamar pelo navegador.
- **Bloqueios**: IPs ou faixas (`203.0.113.0/24`, `2001:db8::/32`), com ou sem prazo. O **bloqueio automático** bloqueia quem acumula recusas.

Cada recusa aparece em **Acessos** com o motivo.

## A API

- `GET /api/agent/config`: o que o widget precisa (ligado, chave do Turnstile, textos).
- `POST /api/agent/session` com `{"turnstile": "…"}`: devolve `{token, expiresAt}`.
- `POST /api/agent` com `Authorization: Bearer <token>` e `{"messages": [{"role": "user", "content": "…"}]}`: a resposta vem em eventos (SSE): `start`, `tool` (nome da ferramenta em uso), `text`, `status`, `error` e `done`.

As conversas não são guardadas.

## Avaliar

`agent/eval.md` tem perguntas de referência. Com o site rodando (`npm run dev`), `npm run agent:eval` faz cada pergunta ao agente e mostra as respostas para você revisar. Gasta tokens do modelo configurado; não faz parte do `npm run test`.
