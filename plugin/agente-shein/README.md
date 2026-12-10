# Agente SHEIN Bilhan — plugin do Cowork

Fases 2 e 3 do agente. Todo dia às 9h ele manda, no Cowork, uma mensagem curta:

- **Como está**: peças e pedidos de ontem, entrega no prazo dos últimos 7 dias,
  pedidos para a coleta de hoje e os que já passaram do prazo, devoluções.
- **Para aprovar**: produtos inteiros sem nenhuma venda há mais de 60 dias,
  numerados. Você responde "aprova 1, 3 e 5" ou "aprova todos".
- **Para você fazer**: custo zerado (tecido ou DTF) e o que mais precisar da sua mão.

Com o seu ok, o agente tira de venda só os números aprovados e confere na SHEIN.
O que não for respondido volta no dia seguinte, se o produto continuar parado.
Para desfazer: "volta o Cam- coracao para a venda".

### Recadastro com capa nova (fase 3)

No dia seguinte à retirada, o produto aparece em **recadastrar com capa nova**,
já com o preço de lançamento (R$ 30–40, nunca abaixo do mínimo). Aprovando o
número:

1. o agente gera uma capa nova no Higgsfield a partir da capa atual e escreve um
   título novo;
2. mostra o rascunho (capa, título, preço, cores, cota que vai gastar);
3. com o seu "pode cadastrar", cria o anúncio novo **fora de venda**, com as
   outras fotos do anúncio antigo;
4. no outro dia ele aparece em **pronto para pôr à venda**. Depois de pôr à
   venda, você ativa a promoção no preço de lançamento pela Central.

Produto com custo zerado (tecido ou DTF) vem sem preço até o custo ser
corrigido. A mensagem também sugere até 3 **kits** (produto parado + campeão
do mesmo modelo) — só ideia; nada é feito na loja.

## Como instalar

1. No Cowork, envie o `agente-shein.zip` (se já tinha a versão anterior, substitua) em Plugins → Enviar plugin (My Uploads).
2. Crie a tarefa agendada: todos os dias às **9h00**, com o texto
   **"Manda a mensagem do dia do agente SHEIN"**.
3. Precisa dos conectores do Supabase (projeto `bilhan-SHEIN-api`) e do Higgsfield ligados.

## De onde vêm os números

O motor (`shein-motor`, no Supabase) roda sozinho às 8h30 e às 18h30, mesmo com
o PC desligado: fotografa o catálogo, calcula custos, parados e entregas, e
deixa as propostas do dia em `shein_acao`. O plugin só lê e monta a mensagem.

## Segurança

- A única função que escreve na SHEIN é a `shein-acao`, e ela só age em ação
  com status `aprovada`.
- Só a conexão do Supabase (o seu Cowork) consegue aprovar: a tabela de ações
  não aceita escrita pela chave pública.
- Antes de tirar, a `shein-acao` confere de novo se o produto continua parado e
  fora de campanha. Se mudou, não mexe e avisa.
- "Tirar de venda" = SKUs em fora de venda (`mall_state 2`), o mesmo caminho da
  skill cadastrar-shein. Dá para voltar.
