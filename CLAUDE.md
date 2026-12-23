# Sheets

Planilha local editada pelo Claude: a pessoa pede no chat, o Claude altera a planilha por ferramentas MCP, e cada pedido vira uma revisão que pode ser desfeita. Edição à mão existe só para corrigir uma célula por vez.

## Licença: GPL-3.0

- O projeto é GPL-3.0-only (`LICENSE`), porque o HyperFormula 3.5.0 é GPLv3. Não troque a licença nem o campo `license` do `package.json`.
- **Nunca atualize o `hyperformula` para 4.x**: a partir dela o pacote é proprietário e exige chave paga. A versão fica fixa em `3.5.0`, sem `^`.
- Dependência nova precisa ter licença compatível com GPLv3 (MIT, BSD, ISC, Apache-2.0, OFL para fontes). Confira antes de instalar.
- O repositório é público: nada de planilhas reais, credenciais, e-mails ou caminhos pessoais em código, testes ou commits.

## O que usar

| Para | Use |
| --- | --- |
| Ambiente | Node 22+, npm, módulos ES, TypeScript (rodado com `tsx`) |
| Servidor | Fastify 5, com `@fastify/static` e `@fastify/multipart` |
| Claude | o comando `claude` instalado, com o login da própria pessoa |
| Ferramentas do Claude | `@modelcontextprotocol/sdk` por HTTP, com `zod` |
| Banco | SQLite com `better-sqlite3` |
| Fórmulas | `hyperformula` 3.5.0 |
| Formatos de número | `numfmt`, com códigos do Excel |
| Arquivos `.xlsx` | `exceljs` (o CSV é lido em `server/files.ts`) |
| Interface | Vue 3 com `<script setup lang="ts">` e Vite, sem biblioteca de componentes |
| Fonte | `@fontsource-variable/archivo` |
| Testes | `vitest` |

Os `overrides` de `unzipper` e `uuid` no `package.json` corrigem falhas de segurança que vêm com o `exceljs`. Mantenha-os.

## Comandos

- `npm run dev`: compila a interface e abre o servidor em http://localhost:4680
- `npm test` e `npm run typecheck`: rode os dois antes de dar algo por pronto
- `npm run build`: só a interface, para `dist/`
- `npx tsx scripts/tokens.ts`: gera `web/src/tokens.css`; rode depois de mudar `tokens.json`
- `npm run probe`: confere se o `claude` real edita uma planilha. Gasta um pouco do plano.

`PORT` muda a porta, `SHEETS_DATA` a pasta de dados (padrão `~/.local/share/sheets`) e `SHEETS_CLAUDE_BIN` o executável do Claude.

## Onde fica cada coisa

- `server/workbook.ts`: a planilha em memória. O HyperFormula guarda o conteúdo; estilos e larguras ficam ao lado.
- `server/tools.ts`: ferramentas e instruções que o Claude recebe
- `server/claude.ts`: execução do `claude` e mensagens de erro
- `server/books.ts`: pedidos em andamento, revisões, desfazer
- `server/store.ts`, `server/files.ts`, `server/app.ts`: banco, importação e exportação, rotas HTTP
- `shared/`: tipos, referências A1 e formatação, usados pelos dois lados
- `web/src/`: interface (`Home`, `Book`, `Grid`, `Chat`)
- `design-system/project/`: tokens, CSS dos componentes e regras visuais

## Regras que não podem quebrar

- **Assinatura, não API:** nunca use chave de API nem o SDK da Anthropic. `claudeEnv` tira `ANTHROPIC_*` do processo. Não use `--bare`, que ignora o login.
- **O Claude só tem as ferramentas da planilha:** mantenha `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` e `--disable-slash-commands`.
- **Pedido inteiro ou nada:** se falhar ou for parado, a planilha volta à última revisão. Toda ferramenta que altera chama `onEdit`.
- **Toda mudança vira revisão**, inclusive a manual e o próprio desfazer.
- **Só este computador:** o servidor escuta em `127.0.0.1` e recusa outros `Host` e `Origin`. O endereço MCP usa um token por pedido.
- **Texto continua texto:** códigos com zero à esquerda, CNPJ e números de 16 dígitos ou mais não podem virar número (`keepsAsText`).
- Um pedido por planilha de cada vez.

## Interface

- Leia `design-system/project/README.md` antes de mexer na tela. Use os tokens, nunca cores soltas no CSS.
- Rosa é só da conversa, amarelo só do que mudou agora, azul-carbono da seleção e das ações.
- Textos da interface em inglês. O Claude responde no idioma da pessoa.
- Confira nos temas claro e escuro e em tela estreita.
- `web/src/tokens.css` é gerado: não edite à mão.

## Testes

- Nos testes, `test/fake-claude.mjs` faz o papel do `claude`; eles não gastam o plano.
- Ferramenta ou operação nova na planilha precisa de teste em `test/workbook.test.ts`; fluxo de pedido, em `test/app.test.ts`.
- Mudança em importação ou exportação precisa de teste de ida e volta em `test/files.test.ts`.

## Commits

Formato `<branch> <tipo>: <descrição>`, com tipos feat, fix, refactor, test, docs, chore, perf e style. Sem linhas de atribuição.
