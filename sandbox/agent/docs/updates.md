# Updates

Um site criado deste template recebe correções e funcionalidades novas do Business-Card com um comando, sem perder a marca nem o conteúdo.

```bash
node sync/business-card.ts
```

## O arquivo que diz o que muda

`sync/business-card.ts` é um arquivo curto do seu projeto, e é a lista completa do que a atualização escreve. Abra para ver, e edite para mudar:

| No arquivo | O que significa |
|---|---|
| `replace` | Pastas e arquivos que ficam iguais aos do Business-Card: `redoma/`, `deps/`, `scripts/`, `sandbox/core/`, `examples/`, `CHANGELOG.md`, `LICENSE-BRAND.md` e `tsconfig.json`. O que você mudou neles é sobrescrito. |
| `takeFields` | O `package.json` continua seu, menos estes campos, que vêm do Business-Card: `scripts`, `workspaces`, `engines`, `allowScripts`, `type` e as dependências. |
| `never` | Nunca tocado, mesmo dentro de uma pasta de `replace`. Para proteger um caminho, acrescente aqui. |
| `after` | Comandos rodados depois de copiar os arquivos: as migrações da versão nova e o `site:build`. |

A pasta `sync/` é sua: nenhuma atualização a sobrescreve. Quando uma versão nova muda a cópia dela deste arquivo, a atualização mostra a diferença e continua usando a sua.

## O que acontece

1. Exige que tudo esteja commitado: o git é o "desfazer".
2. Baixa o Business-Card do endereço em `sync/sources.ts` e mostra a versão atual e a nova e todos os arquivos que mudam (`M`, `A`, `D`). Pede confirmação.
3. Escreve o que o arquivo lista.
4. Roda a segunda etapa **a partir do código novo**: as migrações de arquivos do site que a versão nova precisar, `site:build`, `npm install` e `npm run test`. Se algo falhar, mostra o comando que desfaz.

Revise e commite. Se você publica pelo Git, o push publica. Para a atualização commitar sozinha quando os testes passam:

```bash
node sync/business-card.ts --commit
```

## O que nunca é tocado

`sandbox/site/`, `sandbox/agent/`, `sandbox/public/` (a marca), `sandbox/main.ts`, `sandbox/custom.ts`, `sync/`, `README.md`, `AGENTS.md`, `CLAUDE.md` e os dados (`.data/`, os bancos publicados).

## Versões

Seguem semver. Uma versão major traz no CHANGELOG o que o site precisa ajustar; o que der para automatizar, a segunda etapa faz.

A origem fica em `sync/sources.ts`. `#latest-tag` segue a versão mais nova (a última tag `vX.Y.Z`). Para fixar uma versão, troque por ela:

```ts
export const BUSINESS_CARD = "https://github.com/Moljud-Open-Source/Business-Card.git#v0.2.0";
```

## Só o Redoma

`node sync/redoma.ts` atualiza só o motor (`redoma/` e `deps/`) para o Redoma mais novo. Cada versão do Business-Card já traz o Redoma com que foi testada, então esse comando é para quem mantém o Business-Card.

## Vindo do `npm run update`

Rode `npm run update` uma última vez. Ele traz esta versão, cria a pasta `sync/` e remove o comando antigo.

## Personalizar sem perder no update

Mudanças de código vão em `sandbox/custom.ts` (veja [Personalizar](/docs/personalizar)). Quem edita `sandbox/core/` perde a mudança no próximo update.

Com `npm run restrict on`, agentes de IA (Claude Code) também ficam proibidos de editar `sandbox/core/`, `scripts/`, `examples/` e `sync/`, e de rodar uma atualização.
