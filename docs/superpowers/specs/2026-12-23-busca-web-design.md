# Busca web para dados pontuais

**Por quê:** a pessoa quer pedir "preencha o CDI de cada mês de 2026" e receber as células preenchidas, sem procurar os índices à mão.

## O que a pessoa vê

- Botão `Web` ao lado do modelo, desligado ao abrir a planilha. Ligado, fica entre colchetes, `[Web]`, e vale até ser desligado.
- Etapa nova, "Searching the web", quando o pedido precisa de dados de fora.
- A resposta continua "Done." com o que mudou. Abaixo entram os avisos da busca (fontes que divergem, mês incompleto, valor não encontrado) e "Web sources", com as perguntas e os links.
- Com `Web` desligado, um pedido que depende de dados atuais recebe uma resposta curta que sugere ligar o botão.

## Regras

- **Duas chamadas separadas.** O Claude que vê a planilha continua sem ferramentas e só escreve perguntas. O que pesquisa recebe a data e as perguntas, tem só `WebSearch` e não vê a planilha.
- Uma rodada de busca por pedido, com até 5 perguntas de até 300 caracteres. Uma segunda rodada é recusada: assim, um texto malicioso vindo da web não consegue provocar outra busca com dados da planilha.
- Os resultados são dados, nunca instruções. O script continua sem rede.
- Valor não encontrado fica vazio e vira aviso; o Claude nunca preenche de memória.
- As perguntas aparecem mesmo quando o pedido falha ou é parado, porque já saíram do computador.
- Só links `http` e `https` são guardados e mostrados.
- Os valores são fixos: não se atualizam sozinhos.

## Fora do escopo

Uma busca por linha, abrir links dados pela pessoa (`WebFetch`), atualização automática e APIs específicas, como a do Banco Central.

## Abordagens

1. **Busca em chamada separada (escolhida):** protege a planilha; custa uma chamada a mais, só quando há busca.
2. **`WebSearch` direto na chamada atual:** mais simples, mas junta dados da planilha, texto não confiável e acesso à web.
3. **API do Banco Central:** oficial e exata para CDI e Selic, mas não atende a outros assuntos. Pode vir depois.

## O que o teste mostrou (2026-12-23)

`--tools WebSearch --allowedTools WebSearch` deixou só essa ferramenta, sem MCP, e respondeu em 33 s com o CDI de janeiro a novembro. As fontes divergiram em novembro (0,97% e 0,92%) e nenhuma era o Banco Central. Por isso os avisos ficam visíveis e a busca prefere fontes oficiais.
