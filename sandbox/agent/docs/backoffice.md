# Painel (backoffice)

O painel fica em `/admin` e só abre para quem o Chancela autoriza. Os textos estão em português, inglês e espanhol: troque no seletor do topo.

## Permissões

| Ação | Administrador | `writeAll` | `readAll` |
|---|---|---|---|
| Ver painel e acessos, exportar CSV | sim | sim | sim |
| Configurar o agente (modelos, chaves, limites, textos) | sim | sim | não |
| Cadastrar as APIs do agente | sim | sim | não |
| Configurar e limpar o cache | sim | sim | não |
| Ver e mudar os valores das variáveis de ambiente | sim | sim | não |
| Apagar os valores das variáveis de ambiente e ver o histórico | sim | não | não |
| Retenção e fuso horário | sim | não | não |

Quem só tem `readAll` vê as mesmas páginas, menos **Configurações**, sem poder mudar nada e sem ver os valores das variáveis de ambiente.

## Páginas

- **Painel**: acessos de hoje, ontem, 7 dias, 30 dias e 12 meses, cada um comparado ao período anterior; gráficos por dia e por hora; rotas, origens e países mais comuns. Lê só os totais, por isso é rápido.
- **Acessos**: cada requisição, com filtros por período, IP, rota, caminho, status, tipo (site, API, painel), robô, login e navegador. Pagina por cursor e exporta CSV.
- **Agente**: tudo do agente numa área só, em abas: visão geral, modelos, limites, textos e APIs. Veja [Agente](/docs/agente) e [APIs do agente](/docs/apis).
- **Cache**: veja [Cache](/docs/cache).
- **Variáveis de ambiente**: os valores das variáveis declaradas em `sandbox/env.json`. Veja [Variáveis de ambiente](/docs/variaveis).
- **Configurações** (administradores): fuso horário e retenção.
- **Sobre**: a versão instalada e o que cada permissão permite.

## Por API

Com um token pessoal do Chancela (`cht_…`) no cabeçalho `Authorization: Bearer`, as mesmas permissões valem para:

- `GET /admin/api/dashboard`: os números do painel em JSON;
- `GET /admin/api/views?from=AAAA-MM-DD&to=AAAA-MM-DD&cursor=…`: os acessos, com os mesmos filtros da página;
- `GET /admin/api/views.csv`: o CSV.
