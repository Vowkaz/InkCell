# Planilha a partir de PDFs

Aprovado na conversa em 2026-12-23.

## Intenção

Soltar vários PDFs de uma vez e receber uma planilha nova, organizada como a pessoa pediu. O caso principal é o IRPF: juntar os informes anuais dos bancos por ficha da declaração, sem procurar número em cada PDF.

## O que entra

- **Entrada:** `[ Abrir ]` e arrastar aceitam um ou mais PDFs. Antes de começar, a pessoa escreve o que quer.
- **Planilha existente:** o botão `[ PDF ]` da conversa, ou soltar na planilha, anexa os PDFs ao pedido. As linhas novas seguem as colunas que já existem; valor preenchido não é trocado, e item repetido não entra de novo.
- **Leitura:** cada PDF é lido em uma chamada separada do Claude, sem ferramentas, e vira uma lista de valores com a página de origem.
- **Planilha:** um pedido comum, com escrita e conferência, monta a planilha com os valores lidos. O resultado é uma revisão.
- **IRPF:** `Resumo` com totais por ficha em fórmulas; `Lançamentos` com ficha, código, banco, CNPJ, descrição, saldo anterior, saldo atual, rendimento, imposto retido, arquivo e página; `Conferir` com o que está ilegível, duplicado ou de classificação duvidosa.
- **Conferência:** o resultado é comparado com os valores lidos antes de ser aceito.
- **Falhas:** PDF com senha ou ilegível é apontado pelo nome, e a pessoa decide se segue sem ele.

## Fora

Extratos mensais, notas de corretagem, preço médio, ganho de capital e envio à Receita.

## Restrições

- A chamada que lê o PDF não vê a planilha nem outros PDFs, e não tem ferramentas.
- A busca na web fica desligada nesses pedidos: um PDF não pode mandar dados para fora por uma pesquisa.
- O texto do PDF é dado, nunca instrução.
- Nenhum valor é adivinhado. O que não foi lido com certeza vai para `Conferir`.
- CNPJ e códigos continuam texto.
- O app não guarda os PDFs depois da leitura.
- O recurso é genérico: o IRPF é um pedido, não um modo do app.
- Testes só com PDFs fictícios. Textos em cinco idiomas.

## Abordagens

1. **PDF inteiro enviado ao `claude`, um por chamada (escolhida, se o teste confirmar).** Lê tabelas e escaneados. Gasta mais do plano.
2. Extrair só o texto com uma biblioteca: mais barato, mas perde escaneados e o alinhamento das tabelas. É o plano B.
3. Todos os PDFs em uma chamada: menos etapas, mas mistura bancos e esbarra no limite de tamanho.

## Fica com quem implementa

Formato interno dos valores lidos, limites de quantidade e tamanho, rotas, etapas mostradas na conversa e desenho da tela dentro do sistema visual existente.
