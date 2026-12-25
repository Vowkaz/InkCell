# InkCell

Planilha local em que o Claude faz as edições. A pessoa olha para a planilha, pede, e confere o que mudou.

## A ideia: três vias

A interface funciona como um talão de formulário com vias coloridas. Cada cor de papel diz de quem é aquele espaço.

- **Via branca (`sheet`)**: a planilha. Fica neutra para que os dados e as cores da própria planilha apareçam.
- **Bloco de notas (`note`)**: a conversa com o Claude, em amarelo bem claro, inclusive o campo de escrever. Nenhuma outra parte usa esta cor.
- **Via amarela (`canary`)**: o que o último pedido mudou. É um amarelo forte: célula nessa cor foi alterada agora.
- **Azul-carbono (`carbon`)**: a mão da pessoa. É a cor da seleção, do foco, do botão principal e do pedido que ela escreveu.

A conversa flutua sobre a planilha e tem uma linha perfurada no topo, como a de um bloco. Ela só aparece nesse lugar.

## Cores

- Use `ink` para textos e `ink-soft` para apoio, sobre `sheet`, `frame` e `note`. Sobre `canary` e `carbon-wash`, use só `ink`.
- `canary` significa "mudou agora". Não use em botões, avisos ou destaques de texto.
- `alert` vem sempre com uma frase que explica o erro. A cor sozinha não basta.
- O tema segue o aparelho, e `[ Theme: auto ]` alterna entre automático, claro e escuro. No código, leia `dark` de `web/src/theme.ts`, nunca `prefers-color-scheme`.
- No tema escuro, as cores das células são convertidas só na tela (`web/src/shade.ts`): o tom fica, fundos claros escurecem e o texto mantém contraste de 4,5. O arquivo guarda as cores originais.
- `person-1` a `person-6` são as outras pessoas: o nome no topo e o contorno da seleção delas, sempre com o nome escrito. A própria pessoa continua `carbon`.
- `qr-ink` e `qr-paper` são só do QR code e não mudam com o tema.
- `rule` é só para linhas da grade. Campos e botões usam `edge`, que tem contraste suficiente para mostrar o controle.

## Tipografia

A interface inteira usa a monoespaçada (`font-mono`). Só o conteúdo das células usa a Archivo, que é mais estreita e deixa os números fáceis de comparar. Números usam algarismos tabulares em qualquer lugar onde possam ser comparados. Nada fica abaixo de 13px. Rótulos em caixa normal, nunca só em maiúsculas.

## Forma e espaço

- Tudo tem canto reto. O que flutua tem borda `ink` e a sombra dura `shadow-float`. Nada mais tem sombra.
- Uma coluna cresce para mostrar o número inteiro, porque um número cortado parece outro. Isso é só na tela: a largura salva não muda.
- Até 860px, aparece a planilha ou a conversa, uma por vez, e a coluna A fica fixa. Botões têm 32px de altura e campos, 16px de letra, porque o celular dá zoom em campos menores.
- A planilha é densa (linhas de 28px, até a pessoa arrastar a borda; a borda fica `carbon` sob o mouse). A conversa é folgada (`space-6` entre pedidos).

## Gráficos

- Um gráfico é conteúdo, como as células: usa a Archivo e não leva enfeites de terminal. Só o que mexe nele tem cara de interface, como `[x]` e a alça do canto.
- Um gráfico criado no app usa `chart-1` a `chart-8`, nessa ordem, que o daltonismo não confunde entre vizinhas. `shared/chart-colors.ts` repete os valores, porque eles também vão para o arquivo. Um gráfico importado fica com as cores do arquivo. No tema escuro, `darkMark` clareia na tela só o que sumiria no fundo. Textos usam `ink` e `ink-soft`, nunca a cor da série.
- Linhas da grade em `rule`, eixo em `edge`, borda em `edge`. Selecionado, a borda fica `carbon`; mudado pelo último pedido, ganha um contorno `canary`.
- Gráfico que o app não desenha vira uma caixa que diz o tipo, os intervalos e que ele continua no arquivo. Nada some sem explicação.
- A dica sob o mouse repete o que está nas células; ela nunca é o único lugar de um número.

## Arte em pixels

A arte aparece onde a pessoa chega ou espera, nunca sobre os dados. Tudo parte da mesma ideia: células que viram colunas.

- **Paisagem** (tela inicial): pixels de 3px, seis cores chapadas e tons simulados por pontos (dithering de Bayer). É uma cidade à beira de um lago, e as janelas são células: discretas de dia, acesas aos poucos à noite. O céu segue o horário local, em qualquer tema: o sol cruza das 6h às 18h e a lua, das 18h às 6h.
- **Planilha 3D em ASCII** (etapas do Claude): caracteres densos fazem a sombra. O amarelo marca o que está sendo conferido.
- **Desenhos pequenos**: a folha que espera um pedido, o símbolo do app, o visto e o xis.

## Interface em ASCII

Tudo em volta dos dados parece texto num terminal. As células ficam limpas.

- **Colchetes** `[ ]`: um botão, uma aba selecionada ou a seleção que vai com o pedido. Sob o mouse, o botão inverte as cores.
- **Título com traços** `-- Chat -----` (`rule`): começo de um painel, de uma lista ou de um diálogo.
- **Caixa** `+- - -+` (`box`): onde a pessoa escreve.
- **`>`**: o que a pessoa pediu ou pode abrir. **`├─ └─`**: o que saiu do pedido. **`[+] [-]`**: abre e fecha. **`[ ] [x]`**: liga e desliga.
- **Barra** `[####....]`: a etapa do pedido, ao lado da frase que diz qual é. Mostra etapas, não porcentagem.

Os sinais vêm do CSS com texto alternativo vazio, para o leitor de tela não os ler.

A arte é decoração: o que ela quer dizer está sempre escrito ao lado. Não use fonte de pixels em textos, botões ou células.

## Movimento

Células alteradas aparecem amarelas de imediato, sem piscar. Só a arte em pixels se move, e ela fica parada quando a pessoa pede menos movimento.

## Texto da interface

A interface fala cinco idiomas, com trocadilhos próprios em cada um; o Claude responde na língua de quem pede. A graça fica nas frases de apoio. Botões, avisos de perda e erros dizem primeiro o que importa.

- Diga o que aconteceu e onde: "Changed C2:C240 in Sales", não "Operation completed".
- O botão tem o mesmo nome do começo ao fim: "Undo" gera "Undid: …" no histórico.
- Um erro diz o que fazer: "That code did not work. Sign in again to get a new one."
- Uma tela vazia convida a agir, com um exemplo de pedido real.

## Iconografia e logotipo

Não há logotipo: o nome aparece em pixels, na paisagem. Os controles usam palavras. Um ícone só entra onde a palavra não cabe, e sempre com nome acessível.
