# Plano: gráficos no InkCell

> Execução: na própria sessão (superpowers:executing-plans), uma fase por commit, no branch `graficos`.

**Objetivo:** abrir, mostrar, exportar, criar e editar gráficos.

**Arquitetura:** o XML do gráfico é a única verdade e fica no `Snapshot` da aba, com os intervalos ao lado. Um módulo cuida do XML, outro do pacote `.xlsx`; a planilha mantém intervalos e posição; a tela desenha em SVG a partir de dados resolvidos no servidor.

**Design:** `specs/2026-12-23-graficos-design.md`

## Restrições globais

- `hyperformula` fixo em 3.5.0. Dependências novas: só `jszip` e `@xmldom/xmldom`.
- 200 gráficos e 10 MB por planilha; 2 MB por gráfico; 2.000 pontos por série na tela; mínimo de 120 × 80 px.
- Sem gráficos, o arquivo exportado não muda.
- Mensagem nova do servidor: inglês, com regra em `texts.ts` nos cinco idiomas e caso em `test/texts.test.ts`.
- `npm test` e `npm run typecheck` passam antes de cada commit.

## Arquivos

| Arquivo | Responsabilidade |
| --- | --- |
| `shared/types.ts` | `Chart`, `ChartRef`, `ChartLook`, `ChartView` |
| `server/chart-xml.ts` | Ler, criar e alterar o XML de um gráfico |
| `server/xlsx-charts.ts` | Tirar gráficos do pacote e colocá-los de volta |
| `server/workbook.ts` | Intervalos e posição que acompanham a planilha; dados resolvidos |
| `web/src/chart.ts` | Escalas, marcas e formas, sem DOM |
| `web/src/ChartFigure.vue` | O desenho de um gráfico |
| `web/src/ChartLayer.vue` | Posição, seleção, mover, redimensionar e apagar |

## Pontos de atenção

Entradas que o design implica e que mais podem pegar alguém. Cada uma tem teste na fase indicada.

1. Nome de aba com espaço, apóstrofo ou acento nas referências (fase 1).
2. Desenho com namespace padrão, que hoje derruba a leitura do arquivo (fase 1).
3. Valores todos iguais, negativos, vazios ou uma série de um ponto só (fase 4).
4. Pizza com zeros ou negativos (fase 4).
5. Categorias com datas, que devem aparecer formatadas e não como número de série (fase 3).

## Fase 1: o pacote de ida e volta

Produz: `readCharts(data: Buffer): Promise<{ data: Buffer; charts: Map<string, Chart[]>; theme?: string; warnings: string[] }>` e `writeCharts(file: Buffer, snap: Snapshot, values): Promise<Buffer>` em `server/xlsx-charts.ts`; `chartRefs(xml)` e `fillChart(xml, refs, values)` em `server/chart-xml.ts`.

- [x] Testes em `test/charts.test.ts` com pacotes montados no teste: colunas, várias áreas, nome definido fixo e dinâmico, outro arquivo, tabela dinâmica, grupo, `chartEx`, XML malformado, aba de gráfico, namespace padrão, limites, pontos 1 e 2. Conferir que só mudam intervalos e valores salvos.
- [x] Teste: um arquivo sem gráficos exporta as mesmas partes de antes.
- [x] Implementar e ligar em `importXlsx` e `exportXlsx`, com tema e avisos.
- [x] Conferir com arquivo gerado no LibreOffice, exportado e reaberto nele.
- [x] Commit: `graficos feat: gráficos do .xlsx voltam na exportação`

## Fase 2: o gráfico acompanha a planilha

Produz em `Workbook`: `charts(tab)`, `placeChart(tab, id, at)`, `removeChart(tab, id)`, `setChartRanges(tab, id, ranges)`, `takeChartNotes(): string[]`.

- [x] Testes em `test/workbook.test.ts`, um por linha da tabela "Acompanhar a planilha", mais snapshot antigo sem `charts`.
- [x] Implementar em `insert`, `remove`, `renameTab`, `deleteTab`, `setTable` e `growTable`.
- [x] Commit: `graficos feat: gráficos acompanham linhas, colunas, abas e tabelas`

## Fase 3: dados para a tela e rotas

Produz: `readLook(xml, theme): ChartLook`; `Workbook.chartViews(tab): ChartView[]`; `GET /api/books/:id/charts?tab=`; `POST /api/books/:id/chart` (mover e redimensionar) e `/chart/delete`.

- [x] Testes: cada tipo da tabela "Mostrar", cores do tema, linhas filtradas, vazios, erros, amostra que preserva mínimo e máximo, ponto 5; rotas com revisão, desfazer e bloqueio durante um pedido.
- [x] Implementar.
- [x] Commit: `graficos feat: dados e rotas dos gráficos`

## Fase 4: a tela

- [x] Testes de `web/src/chart.ts`: marcas dos eixos, empilhamento, 100%, pontos 3 e 4.
- [x] `ChartFigure.vue` e `ChartLayer.vue`, ligados em `Grid.vue`; teclado, leitor de tela, textos nos cinco idiomas.
- [x] Conferir no navegador: temas claro e escuro, tela estreita, mover, redimensionar, apagar, desfazer.
- [x] Commit: `graficos feat: gráficos desenhados sobre a planilha`

## Fase 5: o Claude vê os gráficos

- [x] Testes em `test/sandbox.test.ts`: `s.charts()`, `s.editChart(id, { ranges })`, aviso de linhas novas logo abaixo do intervalo, gráficos no contexto e no relatório.
- [x] Implementar em `context.ts`, `script-api.ts`, `sandbox-worker.ts` e `agent.ts`.
- [x] Atualizar `CLAUDE.md`, os READMEs e a página pública.
- [x] Commit: `graficos feat: o Claude vê os gráficos e atualiza os intervalos`

## Fase 6: criar e editar pelo chat

Produz: `createChart(options): { xml, refs }` e `editChart(xml, refs, changes): { xml, refs, lost: string[] }` em `server/chart-xml.ts`; `s.chart`, `s.editChart` completo e `s.removeChart`.

- [x] Testes: cada tipo criado, empilhamento, edição que mantém o resto do XML, troca de tipo com o que se perdeu, lugar livre automático, problemas no relatório, ida e volta, pedido completo em `test/app.test.ts`.
- [x] Cores da sequência em `tokens.json`, com contraste conferido; borda `canary` no gráfico mudado.
- [x] Conferir no LibreOffice e no navegador.
- [x] Commit: `graficos feat: criar e editar gráficos pelo chat`

## Fase 7: revisão final

- [x] Revisão do branch inteiro por um agente novo; corrigir o que for real.
- [x] Deixar um `.xlsx` exportado para a conferência manual no Excel.
- [x] Abertos no Excel por uma pessoa em 2026-12-23: gráficos criados no app e arquivo do LibreOffice, sem reparo. A demonstração pediu reparo porque a entrada, montada à mão, já era inválida.
- [ ] **Pendente, por uma pessoa:** abrir no Excel a demonstração refeita, com gráfico combinado e radar.
- [x] Commit: `graficos fix: ajustes da revisão`
