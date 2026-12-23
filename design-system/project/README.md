# Sheets

Planilha local em que o Claude faz as edições. A pessoa olha para a planilha, pede, e confere o que mudou.

## A ideia: três vias

A interface funciona como um talão de formulário com vias coloridas. Cada cor de papel diz de quem é aquele espaço.

- **Via branca (`sheet`)**: a planilha. Fica neutra para que os dados e as cores da própria planilha apareçam.
- **Via rosa (`rose`)**: a conversa com o Claude. Nenhuma outra parte da tela usa rosa.
- **Via amarela (`canary`)**: o que o último pedido mudou. Se está amarelo, foi alterado agora.
- **Azul-carbono (`carbon`)**: a mão da pessoa. É a cor da seleção, do foco, do botão principal e do pedido que ela escreveu.

Entre a planilha e a conversa há uma linha perfurada, como a de um talão. É o único ornamento do sistema, e só aparece nesse lugar.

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

## Movimento

Células alteradas aparecem amarelas de imediato, sem piscar. Só o indicador de trabalho do Claude se move, e ele fica parado quando a pessoa pede menos movimento.

## Texto da interface

A interface é em inglês; o Claude responde na língua de quem pede.

- Diga o que aconteceu e onde: "Changed C2:C240 in Sales", não "Operation completed".
- O botão tem o mesmo nome do começo ao fim: "Undo" gera "Undid: …" no histórico.
- Um erro diz o que fazer: "Claude Code is signed out. Run `claude` in a terminal, sign in with /login, then try again."
- Uma tela vazia convida a agir, com um exemplo de pedido real.

## Iconografia e logotipo

Não há logotipo: o nome aparece em Archivo, no estilo `title`. Os controles usam palavras. Um ícone só entra onde a palavra não cabe, e sempre com nome acessível.
