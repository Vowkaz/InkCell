# Gráficos no InkCell

Situação: aprovado em 2026-12-23. Data: 2026-12-23.

"Decidido" marca o que a pessoa pediu ou escolheu. "Proposta" marca o que foi preenchido por quem escreveu e pode ser corrigido.

## Por quê

Empresas dependem muito de gráficos, e o app não tem nenhum. Pior: abrir um `.xlsx` com gráficos e exportar de novo os apaga, sem aviso.

## Objetivos (decidido)

1. Abrir um `.xlsx` com gráficos e vê-los na planilha, ligados aos dados.
2. Exportar o `.xlsx` com esses gráficos, nativos e editáveis no Excel.
3. Criar e editar gráficos pelo chat.

São duas entregas. A **entrega 1** cobre 1 e 2; a **entrega 2** cobre 3 sobre a mesma base. Cada uma tem o seu plano. O primeiro plano é só da entrega 1.

## Fora do escopo

- Painel de opções do gráfico. Os ajustes são pelo chat.
- Copiar ou baixar o gráfico como imagem.
- Desenhar com a aparência exata do Excel.
- Imagens, formas e caixas de texto soltas do arquivo: continuam de fora. O aviso de hoje só cobre imagens; formas e caixas de texto ganham um.
- Recuperar gráficos de planilhas importadas antes desta versão. É preciso abrir o arquivo de novo.

## O que seria um fracasso

- O Excel pedir para reparar um arquivo exportado.
- Um gráfico sumir ou mudar sem aviso.
- Um gráfico mostrar números diferentes dos das células.
- Um arquivo sem gráficos passar a ser exportado de outro jeito.

## Caminhos considerados

- **A. Converter para um formato próprio.** Mais simples, mas o arquivo volta sem linha de tendência, rótulos e identidade visual.
- **B. Guardar o original e desenhar uma versão dele. Escolhido.** O que ninguém mexeu volta praticamente igual. Dá mais trabalho, e a tela pode ser mais simples que o Excel.
- **C. Guardar o original e mostrar só uma caixa.** Preserva o arquivo, mas não mostra o gráfico.

## Como funciona hoje

- `importXlsx` (`server/files.ts`) lê o arquivo com o `exceljs` e monta um `Snapshot`. O arquivo original não é guardado.
- `exportXlsx` monta um arquivo novo a partir do `Snapshot`.
- O `exceljs` não lê nem grava gráficos, e grava sempre o tema padrão dele.
- Cada revisão guarda o `Snapshot` inteiro, comprimido, até 200 por planilha. O desfazer restaura um deles.
- `Table` é o modelo a seguir: fica no `Snapshot` por aba e é ajustada em `insert`, `remove`, `renameTab` e `deleteTab` (`server/workbook.ts`).

## Modelo (proposta)

**O XML do gráfico é a única verdade.** Um gráfico importado guarda o XML que veio; um criado no app, na entrega 2, nasce como XML escrito pelo app. Há um só leitor e um só gravador.

Cada aba do `Snapshot` ganha `charts?`, uma lista de:

| Campo | O que é |
| --- | --- |
| `id` | Número único na planilha, que não muda nem é reutilizado |
| `at` | Célula do canto superior esquerdo, deslocamento e tamanho em pixels |
| `refs` | Todos os intervalos do gráfico, na ordem em que aparecem no XML, inclusive nas extensões (rótulos vindos de células, séries filtradas): aba e retângulos, ou nada se a referência foi congelada |
| `xml` | O XML do gráfico |
| `parts` | Arquivos internos de que ele depende: estilo, cores, tema próprio, imagens de preenchimento e formas desenhadas dentro do gráfico |
| `anchor` | A posição original, enquanto ninguém mover ou redimensionar |

- Os intervalos ficam em `refs`, e não só no XML, para acompanhar linhas, colunas e abas sem reescrever o XML a cada mudança. Eles entram no XML ao exportar.
- O `Snapshot` ganha `theme?`, o XML do tema do arquivo, porque muitas cores de gráfico são "cor 1 do tema". Só é guardado quando há gráficos. Se o tema usa imagens, elas saem junto com as referências a elas.
- O que a tela precisa (tipo, título, séries, cores, eixos) é calculado a partir do XML e nunca guardado.
- Snapshots antigos, sem `charts`, continuam válidos.
- Limites: 200 gráficos e 10 MB por planilha, e 2 MB por gráfico, somando XML e partes. O total é baixo porque o `Snapshot` inteiro é gravado a cada edição. O que passar fica de fora, com aviso.
- Uma parte que não puder ser guardada sai com a relação e a referência a ela, para o Excel não reparar o arquivo.

## Entrega 1: abrir, ver e exportar

### Abrir

O app lê os gráficos direto do pacote `.xlsx`, seguindo as relações pasta → aba → desenho → gráfico. Nunca pela ordem ou pelo nome dos arquivos internos.

O `exceljs` recebe uma cópia sem os desenhos que contêm gráficos. Testado: ele falha com um desenho válido que usa o namespace padrão (`<wsDr>` em vez de `<xdr:wsDr>`), e o arquivo inteiro seria recusado. O aviso sobre imagens passa a vir da leitura do pacote.

| No arquivo | O que acontece |
| --- | --- |
| Intervalo simples ou de várias áreas | Vira `refs` |
| Nome definido que aponta para um intervalo fixo | É trocado pelo intervalo, porque o app não guarda nomes |
| Nome dinâmico, como os feitos com `OFFSET`, ou outro arquivo | Os últimos valores salvos são congelados no gráfico, com aviso |
| Gráfico de tabela dinâmica | Vira gráfico comum sobre o mesmo intervalo, com aviso, porque a tabela dinâmica não é mantida |
| Gráfico dentro de um grupo de formas | Sai do grupo e fica no lugar dele, com aviso |
| Dados em linhas, colunas ou abas escondidas à mão | O app já as mostra ao abrir, então entram no gráfico. Se ele as deixava de fora, um aviso diz qual gráfico mudou |
| Aba que é só um gráfico | Fica de fora, com aviso |
| XML malformado ou sem dados aproveitáveis | Só esse gráfico fica de fora, com aviso. O resto do arquivo abre |

Os avisos usam a mensagem que já existe ao importar e dizem quantos gráficos e em qual aba. Relações externas são descartadas.

### Mostrar

O gráfico flutua sobre as células e rola com elas. É desenhado em SVG por código próprio, sem biblioteca.

| Tipo | Tela |
| --- | --- |
| Colunas e barras (lado a lado, empilhadas, 100%), linhas, área, pizza | Desenhado |
| Rosca, dispersão, e colunas com linhas, inclusive com segundo eixo | Desenhado |
| Todos os outros: 3D, radar, bolhas, ações, superfície, cascata, funil, mapa, outras combinações, eixo logarítmico | Caixa com título, tipo, intervalos e a frase de que o gráfico continua no arquivo |

- **Desenha:** título, títulos dos eixos, legenda, cores das séries, formato dos números, limites fixos dos eixos e rótulos de dados simples.
- **Não desenha, mas mantém no arquivo:** linhas de tendência, barras de erro, gradientes, sombras e rótulos personalizados. Nesses casos aparece "Versão simplificada. O arquivo mantém o original."
- **Dados:** vêm do servidor, já resolvidos, porque uma série pode estar em outra aba ou fora da parte carregada da grade. São pedidos de novo a cada versão da planilha.
- **Filtros:** linhas escondidas saem do gráfico, salvo se ele disser o contrário (`plotVisOnly`). Vazios seguem o que o gráfico pede (`dispBlanksAs`). Erro de fórmula conta como vazio.
- **Muitos pontos:** acima de 2.000 por série, a tela mostra uma amostra que preserva mínimos e máximos, e diz isso.
- **Tamanho:** é o que o gráfico tem no Excel, em pixels, calculado ao abrir com as larguras e alturas do XML original. Não muda quando linhas ou colunas embaixo dele mudam. Como as linhas do app costumam ser mais altas, ele em geral cobre menos linhas.
- **Aparência:** é conteúdo, como as células: fonte Archivo, sem enfeites de terminal. No tema escuro, as cores são convertidas só na tela, com `web/src/shade.ts`.
- **Tela estreita:** rola junto com a planilha e passa por baixo da coluna fixa.

### Mexer

- Clicar seleciona. Arrastar move; arrastar o canto redimensiona. Tamanho mínimo de 120 × 80 px.
- `Delete` ou `[ x ]` apaga, sem confirmação, porque dá para desfazer.
- Pelo teclado: `Tab` chega ao gráfico, as setas movem, `Shift` com setas redimensiona e `Esc` volta à grade.
- Cada ação é uma revisão manual. Ficam bloqueadas enquanto o Claude trabalha, como o resto.
- O leitor de tela ouve o tipo, o título e os intervalos.

### Acompanhar a planilha

| Mudança | Gráfico |
| --- | --- |
| Inserir ou apagar linhas e colunas | Intervalos e posição se ajustam |
| Apagar as células embaixo do gráfico, mas não os dados | O gráfico vai para a célula mais próxima que restou |
| Limpar o conteúdo dos dados | O gráfico fica, com valores vazios |
| Renomear aba | As referências mudam junto |
| Tabela cresce, à mão ou refeita maior por um script com o mesmo cabeçalho | Cresce o intervalo que ia da primeira à última linha de dados dela. Coluna nova não cria série |
| Ordenar | O intervalo fica, e o desenho segue a nova ordem |
| Apagar todas as linhas ou colunas de valores de uma série, ou a aba delas | A série sai. Se era a última, ou se o app não sabe desenhar o tipo, o gráfico sai |
| Apagar só o nome ou as categorias de uma série | A série fica, sem nome ou com 1, 2, 3 |
| Apagar a aba do gráfico | O gráfico sai |

Quando um gráfico ou uma série sai por causa de outra mudança, isso aparece na lista do que mudou.

### Exportar

1. O `exceljs` grava o arquivo como hoje, com o tema original quando houver.
2. Se há gráficos, o app abre o pacote e acrescenta desenhos, gráficos, partes, relações e tipos de conteúdo.
3. No XML de cada gráfico mudam só os intervalos e os valores salvos junto deles, que alguns visualizadores usam sem recalcular.
4. O tamanho manda. A posição original, deslocada por linhas e colunas inseridas ou apagadas, só é usada se resultar no mesmo tamanho no arquivo novo. Senão, e para quem foi movido, o gráfico sai preso a uma célula, com tamanho fixo e deslocamento limitado a essa célula.

Sem gráficos, os passos 2 a 4 não rodam, e o arquivo sai como hoje. O CSV não leva gráficos.

"Praticamente igual" significa: mesmo tipo, séries, textos, cores e opções. Não significa bytes idênticos.

### O que o Claude vê

O contexto passa a listar os gráficos de cada aba (`id`, tipo, título, intervalos e posição), para ele não escrever por baixo de um. Nesta entrega, os scripts têm só `s.charts()` e `s.editChart(id, { ranges })`, que troca os intervalos. Sem isso, "adicione as vendas de dezembro" deixaria o gráfico desatualizado. A conferência avisa quando foram escritas linhas logo abaixo do intervalo de um gráfico e mostra os valores dos gráficos mudados. Se pedirem para criar ou mudar outra coisa, ele usa `reply` para dizer que ainda não consegue. As funções que mexem em linhas, colunas e abas já ajustam os gráficos.

## Entrega 2: criar e editar pelo chat

Funções novas para os scripts, além das duas da entrega 1:

- `s.chart({ type, title, categories, series, at, width, height, ... })`: cria e devolve o `id`.
- `s.editChart(id, { ... })`: passa a aceitar título, tipo, séries, cores e lugar. Muda só o que foi informado.
- `s.removeChart(id)`: apaga.

Regras:

- **Tipos:** colunas, barras, linhas, área e pizza, com empilhamento.
- **Editar:** altera só a parte correspondente do XML e mantém o resto.
- **Trocar o tipo:** se o XML não aceita a mudança, o gráfico é recriado com títulos, séries e cores, e a lista do que mudou diz o que se perdeu.
- **Lugar:** sem `at`, o gráfico vai para a direita dos dados, sem cobrir células preenchidas nem outro gráfico.
- **Conferência:** o relatório traz, por gráfico criado ou mudado, as séries e valores resolvidos e os problemas: série vazia, texto no lugar de número, erros, tamanhos diferentes, células cobertas. O Claude não vê a imagem.
- **Destaque:** um gráfico mudado pelo último pedido ganha a borda `canary`.
- **Cores novas:** uma sequência própria entra em `tokens.json`, com contraste conferido nos dois temas, sem usar `canary` nem `note`.

## Restrições

- Valem as regras do `CLAUDE.md`: revisão para toda mudança, pedido inteiro ou nada, script só no QuickJS, `hyperformula` fixo.
- O arquivo não é confiável: o XML é lido sem entidades externas, com limite de tamanho descompactado. Textos vão para a tela como texto, nunca como HTML, e cores são validadas.
- Dependências diretas novas: `jszip` (MIT ou GPLv3), que já vem com o `exceljs`, e `@xmldom/xmldom` (MIT) para alterar o XML. Conferir as licenças ao instalar.
- Mensagens novas do servidor em inglês, com regra em `texts.ts` nos cinco idiomas e caso em `test/texts.test.ts`.
- Atualizar `CLAUDE.md`, os dois READMEs, a página pública (`docs/index.html`, `docs/texts.js`) e o contexto do Claude.

## Testes

- **Ida e volta** (`test/files.test.ts`): cada tipo desenhado e um de cada caso da tabela "Abrir". Conferir que o XML só muda em intervalos e valores.
- **Sem gráficos:** o conteúdo do pacote é o mesmo de antes.
- **Planilha** (`test/workbook.test.ts`): cada linha da tabela "Acompanhar a planilha", e o desfazer.
- **Rotas** (`test/app.test.ts`): dados resolvidos, mover, redimensionar, apagar, bloqueio durante um pedido.
- **Arquivos de teste:** dados inventados, feitos no Excel, Google Sheets, LibreOffice e `openpyxl`, sem nome de autor nos metadados. Os do Excel e do Google Sheets precisam ser criados por uma pessoa.
- **Abertura de verdade:** o LibreOffice pode ser automatizado. Abrir no Excel é uma conferência manual e obrigatória antes de dar a entrega 1 por pronta. **Em aberto:** quem tem o Excel para fazer isso.

## Maior risco

O Excel é rígido e "repara" pacotes com detalhes errados. Por isso, o primeiro passo do plano é o caminho mais curto de ponta a ponta: um arquivo do Excel com um gráfico de colunas é aberto, exportado e aberto de novo no Excel.

## Fica com quem constrói

Divisão em arquivos, nomes internos, formato das rotas, detalhes do SVG (marcas dos eixos, espaçamentos, legenda) e como registrar na revisão quais gráficos mudaram.
