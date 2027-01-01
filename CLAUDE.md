# InkCell

Planilha local editada pelo Claude: a pessoa pede no chat, o Claude escreve um script, o app executa e o Claude confere. Cada pedido vira uma revisão que pode ser desfeita. Edição à mão existe para ajustes rápidos: digitar numa célula, colar um bloco, limpar a seleção, arrastar a borda de colunas e linhas e transformar em tabela, que se ordena e filtra pelo cabeçalho.

## Os dois passos de um pedido

1. **Escrever:** o Claude recebe o pedido, o contexto da planilha (`server/context.ts`) e as últimas 6 mensagens da conversa de quem pediu, e responde só com um script.
2. **Conferir:** o app roda o script numa cópia, isolado, e devolve ao Claude o que mudou, o que foi sobrescrito e os erros de fórmula. Ele responde `OK` ou manda o script corrigido, que roda de novo a partir do original, até 4 vezes.

A conversa é mínima de propósito: a resposta é "Done." com a lista do que mudou, montada pelo app. O Claude só escreve texto (`reply`) quando o pedido não muda nada, como uma pergunta.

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
| Execução dos scripts | `quickjs-emscripten`, dentro de um worker |
| Validação das rotas | `zod` |
| Banco | SQLite com `better-sqlite3` |
| Fórmulas | `hyperformula` 3.5.0 |
| Formatos de número | `numfmt`, com códigos do Excel |
| Arquivos `.xlsx` | `exceljs` (o CSV é lido em `server/files.ts`) |
| Interface | Vue 3 com `<script setup lang="ts">` e Vite, sem biblioteca de componentes |
| QR code | `uqr` |
| Fonte | `@fontsource-variable/archivo` |
| Testes | `vitest` |

Os `overrides` de `unzipper` e `uuid` no `package.json` corrigem falhas de segurança que vêm com o `exceljs`. Mantenha-os.

## Comandos

- `npm run dev`: compila a interface e abre o servidor em http://localhost:4680
- `npm test` e `npm run typecheck`: rode os dois antes de dar algo por pronto
- `npm run build`: só a interface, para `dist/`
- `npx tsx scripts/tokens.ts`: gera `web/src/tokens.css`; rode depois de mudar `tokens.json`
- `npm run team`: mostra o estado do modo equipe. `on NOME`, `invite NOME` e `off` fazem o mesmo que os botões do app, e são a saída quando ninguém da administração lembra a senha
- `npm run probe`: confere se o `claude` real edita uma planilha. Gasta um pouco do plano.

`PORT` muda a porta, `INKCELL_DATA` a pasta de dados (padrão `~/.local/share/inkcell`) e `INKCELL_CLAUDE_BIN` o executável do Claude. `INKCELL_HOST` e `INKCELL_ALLOWED_HOSTS` abrem o servidor para a rede. `INKCELL_PROXY=1` diz que há um proxy na própria máquina, e só então o limite de tentativas usa o `X-Forwarded-For` dele.

## Onde fica cada coisa

- `server/workbook.ts`: a planilha em memória. O HyperFormula guarda o conteúdo; estilos, larguras e alturas ficam ao lado.
- `server/agent.ts`: os dois passos e as instruções que o Claude recebe
- `server/context.ts`: como a planilha é descrita para ele
- `server/script-api.ts`: a API dos scripts e a documentação dela, que vai no prompt
- `server/sandbox.ts`, `server/sandbox-worker.ts`: execução isolada e relatório para a conferência
- `server/search.ts`: a busca na web, em uma chamada separada
- `server/documents.ts`: leitura dos PDFs, uma chamada separada para cada um. Servem para criar uma planilha (`/api/pdfs`) ou preencher uma existente (`/api/books/:id/pdfs`)
- `server/about.ts`: para que serve cada planilha (`about`), escrito e conferido pelo Haiku depois de cada mudança de conteúdo. Só os agentes recebem, em `GET /api/books`, junto com os nomes das abas (`tabNames`), que `addRevision` guarda em `books.tabs`
- `server/claude.ts`: execução do `claude` e mensagens de erro
- `server/login.ts`: o login pelo app, com `claude auth login`: mostra o link e repassa o código. `web/src/login.ts` guarda o estado na tela, e `AccountButton.vue` mostra a conta, troca e sai
- `server/books.ts`: pedidos em andamento, revisões, desfazer
- `server/xlsx-filters.ts`: completa o `exceljs`, que não lê nem grava os valores de um filtro nem diz se a altura de uma linha foi escolhida
- `server/chart-xml.ts`: lê e altera o XML de um gráfico, e troca intervalos. `server/xlsx-charts.ts` tira os gráficos do pacote `.xlsx` antes do `exceljs` e os coloca de volta depois
- `server/chart-write.ts`: cria e edita gráficos pedidos no chat. O Excel é rígido com a ordem dos elementos: use sempre `put`
- `server/chart-look.ts`: o que a tela precisa para desenhar um gráfico. `server/chart-report.ts`: como o Claude o vê e confere
- `server/data-dir.ts`: a pasta dos dados. O app se chamava Sheets: a pasta antiga (`~/.local/share/sheets`) e o banco (`sheets.db`) ganham o nome novo uma vez, e só com o app antigo fechado.
- `server/own-claude.ts`: a conta do Claude de cada convidado e de cada pessoa da equipe
- `server/share.ts`: a segunda porta, aberta só pelo botão `[ compartilhar ]`, com a chave do link e o cookie dos convidados. O que um convidado pode mudar está em `GUEST_WRITES`, em `server/app.ts`
- `server/accounts.ts`: modo equipe, com contas, convites, sessões, chaves de agentes e limite de tentativas. `server/team.ts` é o comando que liga e desliga, e `TeamButton.vue` e `Team.vue` são os botões. `docs/team.md` é o guia de quem instala
- `server/access.ts`: quem pode ler, editar ou administrar cada planilha no modo equipe. `server/log.ts`: o registro de acessos, guardado por um ano
- `web/src/session.ts`: a conta desta aba no modo equipe. `Enter.vue` é a entrada e o convite, `Team.vue` as contas e o registro, `AccessDialog.vue` quem abre a planilha e `MyAccount.vue` a troca de senha
- `web/src/me.ts`: o nome e os códigos desta aba e deste navegador. `People.vue` mostra os outros no topo, e `Grid.vue`, a seleção deles
- `server/store.ts`, `server/files.ts`, `server/app.ts`: banco, importação e exportação, rotas HTTP
- `shared/`: tipos, referências A1 e formatação, usados pelos dois lados
- `web/src/`: interface (`Home`, `Book`, `Grid`, `TableMenu`, `Stats`, `Chat` e `SettingsBar`, o rodapé com conta, tema e idioma); `ChartLayer` e `ChartFigure` mostram os gráficos, com as contas em `chart.ts`; `rows.ts` converte linha em posição na tela quando há filtro
- `design-system/project/`: tokens, CSS dos componentes e regras visuais

## Regras que não podem quebrar

- **Assinatura, não API:** nunca use chave de API nem o SDK da Anthropic. `claudeEnv` tira `ANTHROPIC_*` do processo. Não use `--bare`, que ignora o login.
- **O login é do Claude Code:** `server/login.ts` só abre `claude auth login`, mostra o link dele e repassa o código. Nada de OAuth próprio nem `claude setup-token`: a Anthropic não deixa um app guardar ou intermediar tokens. A conta do dono só muda no próprio computador (`isHere`), porque quem está na rede poderia trocá-la.
- **Cada convidado usa a própria conta do Claude, nunca a do dono:** a Anthropic proíbe atender outras pessoas com a assinatura de alguém. `server/own-claude.ts` dá a cada um uma pasta (`CLAUDE_CONFIG_DIR`), e `claudeEnv(…, home)` tira do processo tudo que é do dono e não abre o navegador deste computador, onde a conta do dono poderia responder. Toda chamada ao `claude` num pedido precisa repassar `home`. Os logins são apagados quando o link muda ou o compartilhamento acaba.
- **Cada convidado tem a própria conversa:** `chat` na mensagem é o id do cookie dele, ou nulo na do dono. PDFs lidos também são separados. As revisões, com o texto do pedido, continuam visíveis a todos.
- **O Claude que vê a planilha não tem ferramenta nenhuma:** mantenha `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` e `--disable-slash-commands`.
- **A busca na web é a única exceção, e roda separada:** `server/search.ts` abre outro `claude` só com `WebSearch`, que recebe as perguntas e nunca a planilha. Só com `Web` ligado no pedido, e uma rodada por pedido: uma segunda deixaria um texto da web mandar dados da planilha para fora.
- **PDF é lido em chamada própria, sem ferramentas:** `server/documents.ts` manda um PDF por vez, sem a planilha e com `--no-session-persistence`, para não ficar cópia no disco. O app também não guarda o PDF. Pedido com PDFs nunca usa a web, mesmo com `Web` ligado: um PDF não pode mandar dados para fora numa busca. Linha malformada na leitura recusa o PDF inteiro, para nenhum valor sumir calado.
- **A conferência do `about` usa a conta de quem mudou a planilha**, nunca a do dono no lugar de outra pessoa: mudança de agente no modo equipe espera a próxima de uma pessoa. Roda sem ferramentas e sem ficar no disco, junta as mudanças de um minuto e, se falhar, mantém o texto antigo com a data antiga. Rota nova que muda o conteúdo entra em `CONTENT`, em `server/app.ts`.
- **Script nunca roda fora do QuickJS:** nada de `eval`, `Function` ou `node:vm` no Node, que não isolam. O texto das células pode influenciar o script. A única porta é `__host`, e toda função dela valida o que recebe.
- **Pedido inteiro ou nada:** o script roda numa cópia, e a planilha aberta só muda depois do `OK`.
- **Toda mudança vira revisão**, inclusive a manual e o próprio desfazer.
- **Só este computador, por padrão:** o servidor escuta em `127.0.0.1`. `INKCELL_HOST` abre para a rede por escolha de quem instala, que cuida do bloqueio, porque não há login. O botão de compartilhar é outra porta, que só abre com a chave do link. A checagem de `Host` (`INKCELL_ALLOWED_HOSTS`) e de `Origin` vale sempre: ela barra outros sites abertos no navegador, o que o firewall não faz.
- **Texto continua texto:** códigos com zero à esquerda, CNPJ e números de 16 dígitos ou mais não podem virar número (`keepsAsText`).
- **Filtro só esconde:** as linhas continuam no arquivo e nas fórmulas. Colar, limpar, copiar e os totais da seleção pulam as escondidas. Uma aba pode ter várias tabelas, que nunca se sobrepõem; ficam no snapshot (`tables`; os antigos têm `table`).
- **Ordenar só mexe nos registros:** títulos de seção e totais dentro da tabela ficam no lugar, e cada trecho entre eles é ordenado sozinho (`records` em `server/workbook.ts`).
- **O XML é o gráfico:** o que veio do arquivo volta igual, menos intervalos, valores salvos e o que foi pedido. Os intervalos ficam fora dele, em `refs`, na ordem em que aparecem, para acompanhar linhas, colunas e abas. Quem mexe no XML tem que manter essa ordem. O que não dá para manter vira aviso, nunca some calado.
- Um pedido por planilha de cada vez.
- **Várias pessoas, uma planilha só:** o servidor recebe as edições em ordem e avisa todos pelos eventos. Na mesma célula vale a última. Nada de CRDT: não há cópias para juntar.
- **Os códigos da aba e do navegador são segredos:** os outros só recebem nome, número e o id derivado (`Person`). A presença fica só na memória; o autor vai na revisão e na mensagem.
- **Nome de agente é etiqueta, não login:** fora do modo equipe, vem no cabeçalho `X-InkCell-Agent` e serve para o histórico, o aviso ao desfazer e o topo. Nunca use para dar permissão.
- **Modo equipe exige identidade em toda rota `/api/`**, inclusive em `localhost`. As exceções estão em `NO_ACCOUNT`, e o que uma conta comum pode fazer, em `MEMBER_ROUTES` e, com o papel exigido na planilha, em `BOOK_ROUTES`, em `server/app.ts`. Rota nova nasce só da administração. O autor vem da conta, nunca do pedido.
- **O modo equipe só muda no próprio computador** (`isHere`), pelo comando ou pelos botões, nunca por um convidado. Desligar pela página pede de novo a senha de quem administra: sessão aberta ou chave de agente não basta. Se já houve equipe, ligar pela página exige a senha de alguém da administração. O estado é lido do banco a cada pedido, porque o comando é outro processo. Cada mudança soma um em `era`, e nada que entrou antes dela continua valendo. O acesso é conferido de novo depois do corpo do pedido (`recheck`): rota que lê o envio por conta própria precisa chamar `by` depois de ler.
- **Senha, convite, chave e sessão só ficam no banco como hash.** O que é secreto aparece uma vez, na resposta que o criou. As exceções são os links de compartilhar (`share` em `settings` e a tabela `links`): quem os criou precisa vê-los de novo, e eles são apagados ao desligar.
- **Quem não tem acesso a uma planilha recebe a mesma resposta de uma que não existe.** Quem cria administra, a administração geral abre todas, e só ela apaga. "Toda a equipe" não inclui agentes, e um agente nunca administra: um texto que ele lê poderia mandá-lo abrir a planilha a outros.
- **O registro de acessos nunca guarda** senhas, chaves, conteúdo de células nem o nome digitado numa entrada que falhou, se não for o de uma conta: há quem digite a senha no campo errado.
- **O modo equipe recusa outros computadores sem HTTPS** (`isExposed`). O código do convite vai depois do `#`, que o navegador não manda ao servidor.
- **A tela só esconde o que a conta não pode fazer:** quem decide é sempre o servidor. O papel chega pelo evento `role` e muda com a planilha aberta.
- **No modo equipe, cada pessoa usa a própria conta do Claude**, a administração também, e tem a própria conversa (`account-N`). A administração vê ainda a conversa de antes do modo equipe. Agente não pede nada (`PEOPLE_ONLY`). Quem perde a edição tem o pedido parado, e conta cancelada tem o login do Claude apagado.
- **O link de uma planilha é de quem a administra** (`links`, em `server/access.ts`): dá leitura ou edição só daquela, cria conta para quem não tem e nunca diminui um acesso. Remover o link não tira quem já entrou. O código vai depois do `#`.
- **Convidado só faz o que está na lista:** rota nova que muda algo fica fechada para ele até entrar em `GUEST_WRITES`. A conta do dono, apagar planilha e compartilhar são só do dono. Compartilhar só liga pelo botão. Depois de ligado, volta com o mesmo link quando o app reinicia, até o dono desligar; mudar o modo equipe também encerra de vez.

## Interface

- Leia `design-system/project/README.md` antes de mexer na tela. Use os tokens, nunca cores soltas no CSS.
- Amarelo-claro (`note`) é só da conversa, amarelo forte (`canary`) só do que mudou agora, azul-carbono da seleção e das ações.
- Arte em pixels só na tela inicial, na conversa vazia e nas etapas do Claude: `web/src/scape.ts` (cidade com dithering) e `web/src/art.ts` (3D em ASCII e desenhos). É código próprio, sem biblioteca; não copie componentes pagos. Precisa parar com `prefers-reduced-motion` e nunca ser a única forma de dizer algo.
- O app todo tem cara de terminal: fonte monoespaçada, botões entre colchetes, títulos com traços (`rule`) e caixas com `+` (`box`). Só o conteúdo das células fica na Archivo, sem enfeite.
- Textos da interface só em `web/src/texts.ts`, em cinco idiomas (inglês, português, chinês, russo e japonês). Não são traduções literais: cada idioma tem as suas brincadeiras, mas a piada nunca esconde o que o botão faz, o que será perdido ou como resolver um erro. O português é o que importa mais.
- O servidor escreve e guarda mensagens em inglês. Mensagem nova precisa de uma regra em `texts.ts` e de um caso em `test/texts.test.ts`.
- O Claude responde no idioma da pessoa.
- O tema vem de `web/src/theme.ts`, nunca de `prefers-color-scheme` direto.
- Confira nos temas claro e escuro e em tela estreita.
- `web/src/tokens.css` é gerado: não edite à mão.

## Testes

- Nos testes, `test/fake-claude.mjs` faz o papel do `claude`; eles não gastam o plano. Um PDF de teste leva a própria resposta depois da primeira linha.
- Operação nova na planilha precisa de teste em `test/workbook.test.ts`; função nova para os scripts, em `test/sandbox.test.ts` e no `API_DOC`; fluxo de pedido, em `test/app.test.ts`.
- Mudança em importação ou exportação precisa de teste de ida e volta em `test/files.test.ts`.

## Commits

Formato `<branch> <tipo>: <descrição>`, com tipos feat, fix, refactor, test, docs, chore, perf e style. Sem linhas de atribuição.
