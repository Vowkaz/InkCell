# Tabelas, filtros e soma da seleção

Aprovado na conversa em 2026-12-23.

## Intenção

A planilha gerada deve servir para analisar os dados na hora, como no Google Sheets, sem pedir cada ordenação ou soma ao Claude.

## O que entra

- **Soma:** com duas ou mais células selecionadas, o rodapé mostra soma, média, contagem, mínimo e máximo. Clicar em um valor copia. Vale para seleções grandes e ignora linhas filtradas.
- **Tabela:** `[ Tabela ]` usa a seleção ou detecta a lista em volta da célula ativa. A primeira linha vira cabeçalho, com linhas alternadas, e fica fixa ao rolar. Dá para voltar ao intervalo comum. Uma tabela por aba.
- **Ordenar:** o menu do cabeçalho tem crescente e decrescente. A linha inteira da tabela se move junto; o cabeçalho fica.
- **Filtrar:** o mesmo menu marca valores e tem busca. As linhas escondidas continuam no arquivo; o rodapé mostra "12 de 240 linhas".
- **Histórico:** criar, desfazer a tabela, ordenar e filtrar são revisões.
- **Claude:** cria, ordena e filtra tabelas pela API dos scripts. Listas que ele gera já nascem como tabela.
- **Excel:** importar e exportar `.xlsx` mantém a tabela e os filtros.

## Fora

Mesclar células, listas suspensas, formatação condicional, gráficos, botões de formatação e mais de uma tabela por aba.

## Restrições

- Snapshots antigos, sem tabela, continuam abrindo.
- Inserir ou apagar linhas e colunas ajusta a tabela e os filtros.
- Colar e limpar com filtro ativo não pode alterar linhas escondidas sem a pessoa ver.
- Seleção, soma e filtros são calculados no servidor: a tela só tem os blocos visíveis.
- Pedido em andamento bloqueia as mudanças, como já ocorre na edição à mão.
- Sem dependência nova. Textos em cinco idiomas. Cores só dos tokens; amarelo continua só para o que mudou agora.

## Abordagens

1. **Tabela guardada no snapshot, ao lado de estilos e larguras (escolhida).** Desfazer, revisões, cópia do Claude e exportação já passam pelo snapshot.
2. Filtro e ordenação só na tela: mais simples, mas se perde ao recarregar, não chega ao Excel e o Claude não vê.
3. Tabela como formatação das células: não há onde guardar filtro nem limites, e as cores se misturam com as da pessoa.

## Fica com quem implementa

Formato interno dos filtros, rotas, detecção da lista e desenho do menu dentro do sistema visual existente.
