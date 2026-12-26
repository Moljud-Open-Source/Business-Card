# Cache

As respostas de `fetch` nas páginas e das APIs do agente são guardadas por um tempo, para o site não chamar a mesma API a cada visita. A página em si não é guardada: é montada a cada acesso.

## Configurar

Em `/admin/cache`:

- **Tempo padrão**, em segundos (300 de início). `0` não guarda.
- **Regras por endereço**, com `*` como coringa: `https://api.exemplo.com/*` → 60. Vale a regra mais específica (o padrão mais longo).
- **Limpar o cache**: tudo, ou só os endereços de um padrão.

## Como funciona

- Cada resposta é guardada para uma combinação de método, endereço, cabeçalhos e corpo. Ao trocar uma variável de ambiente usada na chamada, a resposta antiga deixa de valer.
- Se a API falha (fora do ar ou erro 5xx) e há uma cópia vencida, a cópia é usada (*stale-if-error*). O resultado traz `stale: true`.
- Respostas com erro 5xx não são guardadas. Respostas acima de 1 MB também não.
- Cópias vencidas há mais de uma semana são apagadas de hora em hora.

No template, `r.cached` diz se a resposta veio do cache.
