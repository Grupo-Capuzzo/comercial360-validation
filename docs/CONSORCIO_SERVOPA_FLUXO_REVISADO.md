# Consórcio Servopa — fluxo revisado

## Limite do Portal

O Portal não emite contrato e não realiza reserva de cota. Ele organiza a intenção do cliente, a qualificação recebida da Cazu, a condição consultada e o follow-up do especialista.

O contrato e a venda são concluídos pelo especialista no sistema oficial da Servopa:

<https://www.consorcioservopa.com.br/vendas/grupos>

No momento da verificação, esse endereço redirecionou para o login do ambiente de vendas. O Portal oferece o botão **Abrir vendas Servopa**, em nova aba, sem tentar autenticar ou operar o sistema externo.

Documentos não são obrigatórios nesta etapa do Portal. O fluxo pode futuramente permitir anexos opcionais, mas a venda não fica bloqueada pela ausência deles.

## Fonte de cartas disponíveis

A tabela `public.disponivel_para_vender` possui um snapshot diário das condições comerciais. Na investigação de 08/12/2026:

- 11.037 linhas;
- snapshot mais recente em 08/12/2026, gerado em 07/12/2026;
- 110 grupos e 4 segmentos;
- segmentos: `AUTOMOVEIS`, `CAMINHOES`, `IMOVEIS` e `MOTOCICLETAS`;
- 6.722.354 vagas na soma das linhas, que não deve ser interpretada como número de clientes ou como vagas únicas por grupo.

As colunas relevantes já disponíveis são:

| Uso comercial | Coluna |
| --- | --- |
| Identidade do registro | `id` |
| Atualidade da consulta | `dt_snapshot`, `dt_geracao` |
| Grupo e categoria | `grupo`, `categ` |
| Segmento | `segmento` |
| Prazo | `prz_grp`, `prz_vda` |
| Assembleia e vencimento | `prox_ass`, `venc` |
| Carta e parcela | `vlr_bem`, `vlr_parcela`, `vlr_parc_seg` |
| Seguro | `vlr_seguro`, `seguro` |
| Taxas | `pct_adm`, `pctfun_res` |
| Flex | `flex`, `pct_flexred`, `pct_sld_flex` |
| Lance embutido | `pct_lance_emb` |
| Reajuste | `indice_correcao`, `periodo_correcao`, `dt_ult_reaj` |
| Capacidade | `qt_consorc`, `qt_vagas` |

A condição apresentada ao lead deve guardar o `id`, o snapshot e uma cópia dos valores no momento da consulta. Isso evita que uma atualização posterior da tabela altere silenciosamente uma informação já enviada.

## Qualificação que chega da Cazu

Os leads da Cazu entram em `comercial_360.leads` com `origem = 'Atendimento WhatsApp Cazu'` e `origem_tipo = 'hermes'`. A qualificação complementar fica em `detalhes` e pode incluir:

- `qualificacao.intencao` (`interesse_inicial` ou `pedido_simulacao`);
- `qualificacao.resumo`;
- `qualificacao.faixa_credito`;
- `qualificacao.parcela_confortavel`;
- `qualificacao.valor_interesse`;
- `qualificacao.quantidade_cotas`;
- `qualificacao.urgencia`;
- `autorizacao.intencao_confirmada`;
- `crm_oportunidade_id`;
- `encaminhamento_hermes`, quando houve notificação aos especialistas.

Na mesma conferência havia 10 registros Cazu: 9 com objeto de qualificação, 8 com intenção, 7 já vinculados a uma oportunidade, 4 com intenção confirmada e 3 com registro de encaminhamento Hermes.

## Implementação planejada

1. Exibir a qualificação da Cazu e a condição disponível mais recente no detalhe do lead.
2. Permitir ao especialista selecionar uma condição para apresentar, sem reservar a vaga.
3. Congelar a condição selecionada e registrar a origem (`public.disponivel_para_vender.id` + snapshot).
4. Mostrar o botão **Abrir vendas Servopa** para a conclusão externa.
5. Registrar no CRM que o especialista iniciou ou concluiu o encaminhamento externo, sem afirmar que o contrato foi emitido pelo Portal.

## Segurança a resolver antes da leitura direta

O diagnóstico do Supabase encontrou RLS desabilitado em `public.disponivel_para_vender` e outras tabelas operacionais públicas. Não foi habilitado automaticamente porque ativar RLS sem políticas pode bloquear o processo atual. A leitura para o Portal deve ocorrer por RPC/visão segura com escopo autenticado, e o acesso direto via Data API deve ser revisado administrativamente antes de publicar uma tela de disponibilidade.
