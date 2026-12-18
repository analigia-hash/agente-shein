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

## Semanal (segunda 9h30)

Um relatório por loja, primeiro **Bilhan**, depois **Bubli** (mensagem no
Cowork + PDF):

- **Promoções**: cada ferramenta e campanha aberta no Seller Central, com
  quantos produtos aguentam o desconto sem passar do mínimo (custo + taxas +
  R$ 8), os melhores para inscrever e os campeões que **não** podem entrar.
- **Tendências** da nossa categoria (camiseta, cropped, moletom, plus),
  numeradas: você responde "posta 1 e 3".
- **Campanhas**: ativas e encerradas, com resultado e comparação com a semana
  anterior.
- **Grupos de WhatsApp** com "SHEIN" no nome: resumo dos últimos 7 dias (no
  relatório da Bilhan).

Ele usa o **seu Chrome já logado** (Seller Central das duas lojas e WhatsApp
Web) e só lê: não inscreve, não muda preço, não posta, não escreve em grupo.
Se a sessão tiver caído, ele para e pede para você entrar — senha ninguém
guarda. A margem da Bubli só fica pronta quando o motor passar a fotografar o
catálogo dela; até lá, a Bubli sai sem o "cabe/não cabe".

## Como instalar

1. No Cowork, envie o `agente-shein.zip` (se já tinha a versão anterior, substitua) em Plugins → Enviar plugin (My Uploads).
2. Crie as tarefas agendadas:
   - todos os dias às **9h00**: **"Manda a mensagem do dia do agente SHEIN"**;
   - toda segunda às **9h30**: **"Roda o semanal do agente SHEIN"**.
3. Precisa dos conectores do Supabase (projeto `bilhan-SHEIN-api`) e do Higgsfield ligados.
4. Para o semanal: extensão Claude in Chrome ativa, PC ligado na segunda de
   manhã, e o Chrome logado no Seller Central (Bilhan e Bubli) e no WhatsApp Web.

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
