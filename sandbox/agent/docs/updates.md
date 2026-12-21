# Updates

Um site criado deste template recebe correções e funcionalidades novas do Business-Card com um comando, sem perder a marca nem o conteúdo.

```bash
npm run update
```

## O que acontece

1. Lê a origem em `package.json`: `"template": { "from": "https://github.com/Moljud-Open-Source/Business-Card.git" }`. Sem `#versão`, usa a mais nova (a última tag `vX.Y.Z`).
2. Exige que os arquivos do template estejam sem mudanças pendentes: o git é o "desfazer".
3. Baixa o template e mostra a versão atual → nova, o CHANGELOG entre elas e a lista do que muda (`M`, `A`, `D`). Avisa se você editou arquivos de `sandbox/core/`, que serão substituídos. Pede confirmação.
4. Substitui inteiros `redoma/`, `deps/`, `scripts/`, `sandbox/core/` e `examples/`, e junta o `package.json`.
5. Roda a segunda etapa **a partir do código novo**, que faz as migrações de arquivos do site que a versão nova precisar.
6. Roda `npm install`, `site:build` e `npm run test`. Se algo falhar, mostra o comando que desfaz.

Revise e commite. Se você publica pelo Git, o push publica.

## O que nunca é tocado

`sandbox/site/`, `sandbox/agent/`, `sandbox/public/` (a marca), `sandbox/main.ts`, `sandbox/custom.ts`, `README.md`, `AGENTS.md`, `CLAUDE.md` e os dados (`.data/`, os bancos publicados).

## Versões

Seguem semver. Uma versão major traz no CHANGELOG o que o site precisa ajustar; o que der para automatizar, a segunda etapa faz.

Para fixar uma versão: `"from": "https://github.com/Moljud-Open-Source/Business-Card.git#v0.1.0"`. Para escolher outra na hora: `npm run update -- --to v0.2.0`.

## Personalizar sem perder no update

Mudanças de código vão em `sandbox/custom.ts` (veja [Personalizar](/docs/personalizar)). Quem edita `sandbox/core/` perde a mudança no próximo update.

Com `npm run restrict on`, agentes de IA (Claude Code) também ficam proibidos de editar `sandbox/core/`, `scripts/` e `examples/`.
