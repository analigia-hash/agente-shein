# Agente SHEIN Bilhan

- **Fase 1 — motor** (`supabase/functions/shein-motor`): roda sozinho no Supabase (projeto
  `nhhagrnemdhoollkhbma`) e deixa pronto, em tabelas, o que o agente usa. **Só lê** a API da SHEIN
  (`searchProduct`, `spu-info`, `order-list`, `order-detail`) e grava no banco.
- **Fase 2 — mensagem e aprovação** (`plugin/agente-shein` + `supabase/functions/shein-acao`): o plugin
  do Cowork monta a mensagem das 9h; a Ana aprova pelos números; a `shein-acao` tira de venda só o que
  foi aprovado. Veja "Fase 2" abaixo.

## O que fica pronto

| Tabela / view | O que tem |
|---|---|
| `shein_catalogo_dia` | Foto diária da vitrine, uma linha por SKU: preço, estoque declarado, travas de campanha, data de criação tirada do código |
| `shein_custo_sku` | Custo de cada SKU = tecido + costura (`peca_custo`) + DTF (`dtf_custo`). `custo_total` vazio = sem sugestão de preço |
| `shein_alerta_custo` | Por cor (SKC): `tecido zerado`, `dtf zerado`, `estampa sem DTF`, `sem vinculo com peca`. Costura zerada não é alerta |
| `shein_parados` | Regra dos 60 dias, por SKC (`nivel='skc'`) e por SPU (`nivel='spu'`): `parado`, `novo sem venda`, `vendendo`, `sazonal` |
| `shein_pedido_envio` | Pedido, hora de chegada (addTime), prazo, hora de envio, situação, todos os horários brutos |
| `shein_envio_taxa_dia` | Taxa de envio no prazo por dia de chegada |
| `shein_motor_execucao` | Log de cada rodada (ok, resumo, erro) |

## Regras

- **60 dias sem venda**: zero peças vendidas (`venda_marketplace`, SHEIN/bilhan, sem `motivo_excl`) nos últimos 60 dias.
  `parado` só se está no ar há mais de 60 dias; senão `novo sem venda`. "No ar desde" = data do código
  (`skcName` 2 letras + AAMMDD, `spuName` 1 letra + AAMMDD); sem código legível, a primeira foto em que apareceu.
- **Moletom** (`supplierCode` começa com `Mol.`) fica `sazonal` de outubro a março.
- **Custo**: a peça do estoque vem do que o `vendas-traduzir` já resolveu para aquele skuCode; SKU que nunca
  vendeu usa a cor de outro tamanho da mesma cor + o tamanho do catálogo, pelo mesmo tradutor. A estampa é o que
  vem depois do hífen no `supplierCode`, casada com `dtf_alias` (mesma regra do app de estoque DTF).
- **Envio**: o que a SHEIN cobra é a coleta pela transportadora. Envio = `pickUpTime`; prazo =
  `requestHandoverTime` (23:59 do dia seguinte à chegada). Pedido sem coleta é buscado de novo a cada rodada.
  O motor grava todos os horários do `order-detail`; quais campos são prazo e envio fica em
  `configuracao` (`shein_motor.campos_envio`, `shein_motor.campos_prazo`). Para corrigir: mudar o valor e rodar
  `select shein_envio_derivar();`.

Parâmetros em `configuracao`: `shein_motor.dias_parado` (60), `shein_motor.meses_moletom_fora` (10,11,12,1,2,3).

## Como roda

Edge function `shein-motor` (chama a SHEIN direto, pelo proxy de IP fixo, no padrão do `devolucoes-sync`):

| Corpo | O que faz |
|---|---|
| `{"acao":"diario"}` | catálogo → custos → parados (cron `shein-motor-diario`, 08:30 de Brasília) |
| `{"acao":"envios","dias":10}` | pedidos dos últimos N dias, máx. 30 (crons `shein-motor-envios-manha` 08:30 e `shein-motor-envios-tarde` 18:30 de Brasília) |
| `{"acao":"catalogo"\|"custos"\|"parados","dia":"AAAA-MM-DD"}` | um passo só |
| `{"acao":"amostra"}` | 1 produto e 1 pedido crus, para conferir nomes de campo (só com a chave de serviço) |
| `"esperar": true` | responde no fim, em vez de seguir em segundo plano |

## Fase 2 — mensagem diária e aprovação

Decisões da Ana (10/12/2026): mensagem **no Cowork**, às **9h**; **só a Ana** aprova; a regra dos
60 dias tira **o produto inteiro** (SPU sem venda em nenhuma cor).

| Peça | O que faz |
|---|---|
| `shein_acao` | Cada ação proposta, o ok da Ana e a resposta da SHEIN. Status: `proposta` → `aprovada`/`recusada`/`expirada` → `executando` → `executada`/`erro` |
| `shein_propor_acoes(dia)` | Chamada no fim do `diario`. Propõe tirar de venda os SPUs `parado`, fora de campanha, que ainda não saíram (máx. `shein_agente.max_por_dia` = 15). Proposta sem resposta expira no dia seguinte e volta se o produto continuar parado. Não renumera o dia |
| `shein_resumo_dia(dia)` | JSON com tudo da mensagem: vendas de ontem, entregas (7 dias, coletar hoje, já atrasados), devoluções, parados, custo zerado, propostas |
| `shein_aprovar(dia, números, sim/não)` | Grava o ok (ou a recusa) da Ana |
| `shein_executar_aprovadas()` | Dispara a `shein-acao` |
| `shein_pedir_volta(spu)` | Desfaz uma retirada (volta à venda) |
| edge function `shein-acao` | **Única que escreve na SHEIN.** Só age em linha `aprovada`. Confere de novo se o produto continua parado e fora de campanha, manda `partialEdit` com `mall_state` 2 (tirar) ou 1 (voltar) em todos os SKUs, e confere no `spu-info` |

Segurança: `shein_acao` tem RLS sem policy e as funções são revogadas de `anon`/`authenticated`, então a
chave pública não aprova nada; quem aprova é o plugin, pela conexão do Supabase. O cliente da API
(`shein.ts`, igual nas duas funções) recusa qualquer endpoint fora da lista que cada função passa.

"Tirar de venda" usa `partialEdit` + `mall_state`, o caminho já testado pela skill `cadastrar-shein`,
e não o `modify-skc-shelf` (vitrine), que nunca foi chamado pela loja e cujo corpo não está documentado.

## Fase 3 — recadastro com capa nova e kits

Produto que saiu de venda vira, no dia seguinte, proposta de **recadastro**:
anúncio novo, fora de venda, com capa nova (Higgsfield, a partir da capa
atual), título novo e as outras fotos do antigo. Duas aprovações da Ana: a
ideia e depois o rascunho. Depois de criado, vira proposta de **pôr à venda**;
a promoção no preço de lançamento é ativada por ela na Central.

- Preço (`shein_preco_lancamento`): mínimo = (custo + R$ 8) / (1 − 20% de
  taxas); venda = o maior entre o mínimo e R$ 29,90 (faixa 30–40), terminado
  em ,90; cadastro = venda × 1,20. Tecido/DTF zerado: sem preço.
- `shein-acao` ganhou `{"acao":"rascunho"}` (só leitura: spu-info, códigos
  repetidos, cota) e a execução de `recadastrar` (transform-pic +
  publishOrEdit) e `por_venda` (partialEdit mall_state 1).
- `supplier_sku` novo com sufixo `-R1`…`-R9`; `supplier_code` mantido para o
  custo continuar ligado. Busto < 80 cm é dobrado (largura → circunferência).
- Kits (`shein_sugerir_kits`): parado + campeão de vendas do mesmo modelo,
  só sugestão na mensagem.
- Configuração: `shein_agente.taxa_shein`, `margem_minima`,
  `faixa_lancamento`, `fator_cadastro`, `recadastro_por_dia`, `kits_por_dia`.

## Semanal — promoções, tendências, campanhas e WhatsApp

Skill `agente-shein-semanal` do plugin, segunda 9h30 no Cowork, Bilhan e depois
Bubli em relatórios separados. O navegador (Chrome da Ana, só leitura) traz o
que a API não dá: ferramentas de promoção, tendências, campanhas e os grupos de
WhatsApp. O banco faz a conta de margem e guarda o que foi lido:

- `shein_margem_produtos(loja)`: por produto, preço atual, custo, mínimo e
  `desconto_max_pct`; `shein_cabe_no_desconto(pct, loja)`: quem cabe, quem não
  cabe, os melhores e os que não podem entrar; `shein_margem_resumo(loja)`.
- `shein_semana_item`: o que foi lido por loja/semana/seção e a decisão da Ana
  (`shein_semana_gravar`, `shein_semana_ler`, `shein_semana_decidir`).
- Bubli: margem pendente até o motor fotografar o catálogo dela (a credencial
  já está em `shein_lojas_credenciais`).

## Arquivos

```
supabase/migrations/   tabelas, funções SQL e crons
supabase/functions/shein-motor/
  index.ts             entrada e log
  shein.ts             assinatura HMAC, proxy, só endpoints de leitura
  catalogo.ts          searchProduct -> shein_catalogo_dia
  custos.ts            custo por SKU e alertas
  envios.ts            order-list + order-detail -> shein_pedido_envio
  vendas/peca.ts       cópia da parte SHEIN do tradutor do vendas-traduzir
  vendas/dtf.ts        cópia da ligação estampa -> DTF do app de estoque DTF
supabase/functions/shein-acao/
  index.ts             executa as ações aprovadas (partialEdit) e confere (spu-info)
  regras.ts            corpo do partialEdit e leitura do mall_state
  shein.ts             o mesmo cliente do motor (o teste confere que é igual)
plugin/agente-shein/   plugin do Cowork (skill agente-shein)
testes/                regras puras: node --experimental-strip-types --test testes/regras.test.ts
```

## Publicar

```bash
supabase functions deploy shein-motor --project-ref nhhagrnemdhoollkhbma
supabase functions deploy shein-acao --project-ref nhhagrnemdhoollkhbma
supabase db push --project-ref nhhagrnemdhoollkhbma
```

Plugin: zipar a pasta `plugin/agente-shein` (com `.claude-plugin/` na raiz do zip) e enviar no Cowork.
