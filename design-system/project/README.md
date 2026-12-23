# Sheets

Planilha local em que o Claude faz as edições. A pessoa olha para a planilha, pede, e confere o que mudou.

## A ideia: três vias

A interface funciona como um talão de formulário com vias coloridas. Cada cor de papel diz de quem é aquele espaço.

- **Via branca (`sheet`)**: a planilha. Fica neutra para que os dados e as cores da própria planilha apareçam.
- **Via rosa (`rose`)**: a conversa com o Claude. Fora da paisagem da tela inicial, nenhuma outra parte usa rosa.
- **Via amarela (`canary`)**: o que o último pedido mudou. Se está amarelo, foi alterado agora.
- **Azul-carbono (`carbon`)**: a mão da pessoa. É a cor da seleção, do foco, do botão principal e do pedido que ela escreveu.

Entre a planilha e a conversa há uma linha perfurada, como a de um talão. Ela só aparece nesse lugar.

## Cores

- Use `ink` para textos e `ink-soft` para apoio, sobre `sheet`, `frame` e `rose`. Sobre `canary` e `carbon-wash`, use só `ink`.
- `canary` significa "mudou agora". Não use em botões, avisos ou destaques de texto.
- `alert` vem sempre com uma frase que explica o erro. A cor sozinha não basta.
- `rule` é só para linhas da grade. Campos e botões usam `edge`, que tem contraste suficiente para mostrar o controle.

## Tipografia

Uma só família, a Archivo, desenhada para impressos e telas. Números usam algarismos tabulares em qualquer lugar onde possam ser comparados. Nada fica abaixo de 13px. Rótulos em caixa normal, nunca só em maiúsculas.

## Forma e espaço

- Papel tem canto reto: células, vias e painéis usam `radius-0`.
- Controles usam `radius-1`; o que flutua usa `radius-2` e `shadow-float`. Nada mais tem sombra.
- A planilha é densa (linhas de 28px). A conversa é folgada (`space-6` entre pedidos).

## Arte em pixels

A arte aparece onde a pessoa chega ou espera, nunca sobre os dados. Tudo parte da mesma ideia: células que viram colunas.

- **Paisagem** (tela inicial): pixels de 3px, seis cores chapadas e tons simulados por pontos (dithering de Bayer). As montanhas são colunas de gráfico, e o sol segue o mouse. No tema escuro, anoitece.
- **Planilha 3D em ASCII** (etapas do Claude): caracteres densos fazem a sombra. O amarelo marca o que está sendo conferido.
- **Desenhos pequenos**: a folha que espera um pedido, o símbolo do app, o visto e o xis.

A arte é decoração: o que ela quer dizer está sempre escrito ao lado. Não use fonte de pixels em textos, botões ou células.

## Movimento

Células alteradas aparecem amarelas de imediato, sem piscar. Só a arte em pixels se move, e ela fica parada quando a pessoa pede menos movimento.

## Texto da interface

A interface é em inglês; o Claude responde na língua de quem pede.

- Diga o que aconteceu e onde: "Changed C2:C240 in Sales", não "Operation completed".
- O botão tem o mesmo nome do começo ao fim: "Undo" gera "Undid: …" no histórico.
- Um erro diz o que fazer: "Claude Code is signed out. Run `claude` in a terminal, sign in with /login, then try again."
- Uma tela vazia convida a agir, com um exemplo de pedido real.

## Iconografia e logotipo

Não há logotipo: o nome aparece em Archivo, no estilo `title`. Os controles usam palavras. Um ícone só entra onde a palavra não cabe, e sempre com nome acessível.
