# Agente

Um assistente de IA para os visitantes, num chat flutuante em todas as páginas. Ele responde com base nos arquivos de `sandbox/agent/` e, se você quiser, em APIs cadastradas no painel.

## Ligar

1. No painel, tudo do agente fica em **Agente**, separado em abas. Em **Modelos** (`/admin/agent/models`), cadastre o **modelo principal**: o tipo (Anthropic ou compatível com OpenAI), o endereço da API, o nome do modelo e a chave. A chave nunca é mostrada de novo, só os 4 últimos caracteres. **Testar** envia uma pergunta curta ao modelo com o que está no formulário, antes de salvar, e mostra a resposta ou o motivo da falha. O teste gasta alguns tokens no provedor, que não entram nos limites do agente.
2. Opcional: um **modelo reserva**. Se o principal falhar (fora do ar, erro 5xx, 429, tempo esgotado ou recusa), o reserva responde.
3. Em **Visão geral** (`/admin/agent`), marque **Agente ligado no site**.

O chat aparece por `site/_partials/agent-widget.html`, incluído no layout. Apague o include para tirar o chat.

## O que ele lê

- `agent/README.md`: as instruções (o system prompt). Diga quem ele é, sobre o que responde e como.
- Os outros arquivos de `agent/`, com as ferramentas `list_files` e `read_file`. Aqui, `agent/docs/*.md` são também as páginas `/docs`: uma fonte só para o site e o agente.
- As APIs de `/admin/agent/apis`, com a ferramenta `call_api`. Veja [APIs do agente](/docs/apis).

Ele não lê `site/`, as variáveis de ambiente nem as configurações.

## Limites de uso

Em **Limites** (`/admin/agent/limits`):

- **Tokens por dia, para todos** e **por IP**. Antes de cada chamada ao modelo, o máximo que ela pode gastar é reservado; depois, a reserva é acertada pelo uso real. Assim chamadas simultâneas não passam do limite juntas. O dia segue o fuso do painel.
- **Rodadas de ferramentas** por pergunta, **histórico** enviado ao modelo (mensagens e caracteres) e **caracteres por leitura** de arquivo.

Quando um limite estoura, o visitante recebe a mensagem de limite (editável por idioma em **Textos**, `/admin/agent/messages`) e o status 429 com `Retry-After`.

Os limites de tokens são o que protege o agente de uso excessivo: não há verificação de visitante, limite de perguntas por minuto nem bloqueio de IPs. Cada recusa aparece em **Acessos** com o motivo.

## A API

- `GET /api/agent/config`: o que o widget precisa (ligado, textos).
- `POST /api/agent` com `{"messages": [{"role": "user", "content": "…"}]}`: a resposta vem em eventos (SSE): `start`, `tool` (nome da ferramenta em uso), `text`, `status`, `error` e `done`.

As conversas não são guardadas.

## Avaliar

`agent/eval.md` tem perguntas de referência. Com o site rodando (`npm run dev`), `npm run agent:eval` faz cada pergunta ao agente e mostra as respostas para você revisar. Gasta tokens do modelo configurado; não faz parte do `npm run test`.
