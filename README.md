# Agente SHEIN Bilhan — motor (fase 1)

Motor que roda sozinho no Supabase (projeto `nhhagrnemdhoollkhbma`) e deixa pronto, em tabelas,
o que o agente da fase 2 vai usar. **Nada aqui altera a loja**: só lê a API da SHEIN e grava no banco.
O cliente da API recusa qualquer endpoint fora de `searchProduct`, `order-list` e `order-detail`.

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
| `{"acao":"envios","dias":10}` | pedidos dos últimos N dias, máx. 30 (crons `shein-motor-envios-manha` 08:30 e `shein-motor-envios-tarde` 16:00 de Brasília) |
| `{"acao":"catalogo"\|"custos"\|"parados","dia":"AAAA-MM-DD"}` | um passo só |
| `{"acao":"amostra"}` | 1 produto e 1 pedido crus, para conferir nomes de campo (só com a chave de serviço) |
| `"esperar": true` | responde no fim, em vez de seguir em segundo plano |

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
testes/                regras puras: node --experimental-strip-types --test testes/regras.test.ts
```

## Publicar

```bash
supabase functions deploy shein-motor --project-ref nhhagrnemdhoollkhbma
supabase db push --project-ref nhhagrnemdhoollkhbma
```
