# Comercial 360 — regras de leitura e conferência

**Verificação:** 03/12/2026 · projeto Supabase Servopa Integrations (`umvldqzzliqmgkvoedyd`).
**Escopo:** leitura do Comercial 360 no Portal; nenhuma identidade é conciliada apenas pelo nome.

## Matriz de fonte e regra

| Tela / informação | Fonte usada | Chave e regra | Limite que deve aparecer na tela |
| --- | --- | --- | --- |
| Lista de clientes | `api_comercial.crm_escopo_consultar` → `crm_scope_private.rows(scope, 'clients')` | `cliente_id_global`; contagens de vínculo e status são do cadastro Comercial 360 | Status geral do cliente não substitui o status de cada vínculo. |
| Vínculos de produto e empresa | `comercial_360.cliente_produtos`, `produtos`, `empresas`, `cliente_produto_fontes` | Cliente global + produto do catálogo; filtrar cada produto com `product_access(scope)` | D4 é histórico contratual; App é resumo operacional; Servopa é consórcio. Não somar fontes espelhadas. |
| Posição atual App | `comercial_360.investimento_posicoes`, com `produto_fontes` ativo para `GRUPO_CAPUZZO_APP` | Última `data_referencia` disponível por `cliente_id_global + produto_id`; guardar a data daquela linha | A tela identifica a métrica como posição atual e a data é por posição. Histórico de linhas não é somado como novas aquisições. |
| Histórico de posição | `comercial_360.investimento_posicoes` | Mesmo cliente/produto; até 100 linhas mais recentes na ficha | É trilha de origem. Repetição mensal, por si só, não é nova aquisição. |
| Condomínios, Agro, GT e Vila Potiron | `integracao_grupo_app.registros_raw` e consolidação C360 | O dado de origem é resumo operacional; manter a última posição de cada cliente/produto e sua referência própria | Linhas com `status_processamento` diferente de `processado` ficam fora da posição conciliada e contam como pendência, sem divulgar seu valor como saldo validado. |
| Ações Ether Nexus | App e `comercial_360.investimento_posicoes` | A fonte disponível não prova a chave da participação entre competências nem separa com segurança repetição e aquisição adicional | Mostra contagens das linhas e marca a conciliação necessária. Valores ficam fora do subtotal validado. Não deduplicar por nome, valor ou ID de linha isolado. |
| Health Club / Ações Word Gym | `raw_acoes_health_club`; catálogo `ACOES_WORD_GYM` | Produto existente da empresa Word Gym | O mapeamento `GRUPO_CAPUZZO_APP` é acrescentado sem remover o mapeamento `MANUAL`. A origem consultada não informa competência nem rendimento pago. |
| Produção mensal Saúde Prime | `integracao_d4.registros_raw` (`D4_INVESTIMENTOS`) | `source_record_key` (ou ID raw se vazio), `payload.condominio = Saúde Prime`, `data_contrato` | Conta contratos e clientes distintos por competência. Não representa cotas/saldo do App. |
| Situação atual dos contratos Saúde Prime | `D4_VIGENCIA_CONTRATOS` | Correspondência por CPF normalizado + data do contrato; usar situação somente quando os valores distintos de situação concordam | Só `ativo` conta como ativo e só `inativo` como inativo. `revisar`, correspondência ausente ou situações conflitantes contam como situação não confirmada. |
| Consórcio | `public.bd_producao`, `public.bd_clientes`, `public.inadimplentes` | Contrato/cota e CPF/CNPJ normalizado; contrato e cliente são unidades diferentes | Cotas ativas, clientes distintos, vínculos C360, produção por venda e inadimplência ficam como indicadores separados. |
| Contratos de serviço e histórico | `comercial_360.cliente_produtos`, `cliente_produto_fontes`, `cliente_produto_eventos`; histórico recebido em `integracao_d4.registros_raw` | `cliente_id_global`, produto, registro de origem e evento; preservar `em validação` | Encerramento de um serviço não apaga outros vínculos ativos do mesmo cliente. Título Privado e Cessão de Crédito continuam identificáveis pelo instrumento original. |
| Oportunidades e leads | `crm.oportunidades`, `crm.pipeline_etapas`, `comercial_360.leads` | `cliente_id_global` e produto permitido no escopo | Negociação pode existir ao mesmo tempo que contratos ativos ou encerrados. Valores obedecem à permissão do usuário. |
| Permissões de valores | `seguranca_comercial.usuarios` | Mesmo critério de `pode_ver_dados_pessoais` e `pode_ver_valores` usado pelo dashboard | Sem permissão, valores aparecem nulos/ocultos; nomes, status e quantidades não são convertidos artificialmente em zero. |

## Estado encontrado na execução

- A lista e o perfil já chegavam pelo caminho de RPC com sessão e escopo, mas a ficha retornava apenas dados cadastrais. A nova ficha também consulta vínculos, fontes, posição atual, histórico, eventos, contratos Servopa, oportunidades e leads dentro do mesmo escopo.
- O painel mensal Saúde Prime anterior lia `cliente_produto_fontes`. A execução passou a usar a carga contratual D4 mais recente do hub, sem misturar a posição App.
- A carga App inclui linhas não conciliadas por identidade. Correspondência exata por e-mail a `cliente_identificadores` não encontrou cliente único para as linhas em revisão consultadas; elas permanecem pendentes. Nenhum vínculo por nome foi criado.
- A ficha só consulta contratos e dados cadastrais Servopa em escopos que autorizam o produto Consórcio; em outros escopos, contato/endereço vêm do cadastro ERP/Comercial 360.
- A tabela de produção D4 tem situações exatas `ativo`, `inativo` e `revisar`. Uma busca textual por `ativ` confundia os rótulos `ativo` e `inativo`; a regra nova compara os estados exatos.
- `ACOES_WORD_GYM` já existia e tinha fonte `MANUAL`; a nova associação ao App mantém a fonte manual.
- O subtotal do App é explicitamente um **subtotal de posições conciliadas**, não um total final do Grupo, quando houver fonte em revisão ou posição acionária sem chave comprovada.
- Recontagem no Servopa: `public.bd_producao` retorna **158 cotas ativas / 88 clientes distintos**; `comercial_360.cliente_produtos` retorna **125 vínculos ativos** de Consórcio. As três contagens permanecem com unidades diferentes.
- Saúde Prime em novembro/2026 no D4: **5 contratos, 4 clientes, 5 situações ativas confirmadas**. Outubro: **1 contrato, 1 cliente, 1 ativo**. Em agosto, 10 contratos têm 5 situações ativas confirmadas e 5 em `revisar`; a situação não confirmada não é apresentada como ativa.
- Saúde Prime App na referência mais recente (30/11): origem por e-mail tem **33 identidades / 89 cotas**, com 31 identidades conciliadas e 2 em revisão; consolidado C360 tem **32 clientes / 74 cotas / R$ 3.520.000**, dos quais 29 têm saldo positivo. A diferença de **15 cotas / R$ 750.000** continua sem correspondência segura. As duas identidades não conciliadas não são vinculadas por nome nem adicionadas ao consolidado.
- A carga App tem **25 linhas pendentes** entre as tabelas auditadas: 7 Agro, 6 Construção Civil e 12 Saúde Prime. A última posição por e-mail de Saúde Prime usa somente 2 identidades em revisão; as outras linhas são histórico e não devem ser somadas como saldo atual.
- Ether Nexus tem **56 linhas raw** (50 ativas, 4 reservadas e 2 canceladas). A fonte não possui competência mensal; foram encontrados 9 agrupamentos anônimos com mesma identidade/valor/participação e 41 linhas adicionais dentro desses agrupamentos. Isso confirma que soma ou deduplicação por valor não é uma regra segura.
- Nas últimas posições C360 de Saúde Prime, Construção Civil e Agronegócio, os campos de aporte/retirada não estão preenchidos. O histórico contratual D4 contém eventos `retirada` (15 Agro e 81 Construção Civil); esses eventos aparecem na ficha como eventos contratuais, não como movimento financeiro mensal do App.

## Conferências reproduzíveis (somente agregadas)

Execute no projeto Servopa Integrations, em modo de leitura:

```sql
-- Unidades de consórcio não são intercambiáveis.
SELECT
  count(*) FILTER (WHERE upper(btrim(ds_situacao)) = 'ATIVO') AS cotas_ativas,
  count(DISTINCT regexp_replace(coalesce(nm_cpfcnpj_consorciado,''), '\\D','','g'))
    FILTER (WHERE upper(btrim(ds_situacao)) = 'ATIVO') AS clientes_com_cota_ativa
FROM public.bd_producao;

SELECT count(*) AS vinculos_comerciais_ativos
FROM comercial_360.cliente_produtos cp
JOIN comercial_360.produtos p USING (produto_id)
WHERE p.codigo = 'CONSORCIO' AND lower(cp.status) = 'ativo';

-- Produção Saúde Prime (contratos D4) por mês, separada da carteira App.
SELECT date_trunc('month', data_contrato)::date AS mes,
       count(DISTINCT coalesce(nullif(source_record_key,''), registro_raw_id::text)) AS contratos,
       count(DISTINCT coalesce(cliente_id_global::text, nullif(cpf_normalizado,''))) AS clientes
FROM integracao_d4.registros_raw
WHERE fonte_codigo = 'D4_INVESTIMENTOS'
  AND status_processamento = 'processado'
  AND lower(payload->>'condominio') = 'saúde prime'
GROUP BY 1 ORDER BY 1;

-- Cobertura da carga App e pendências sem expor identidade ou valores.
SELECT tabela_origem, status_processamento, count(*) AS linhas,
       count(DISTINCT email_normalizado) AS identidades_de_email
FROM integracao_grupo_app.registros_raw
GROUP BY 1,2 ORDER BY 1,2;
```

## Critérios de aceite e limites

1. **Cliente em várias empresas:** filtro por `empresa_id`/`produto_access` em cada array da ficha. A mesma pessoa pode aparecer com produtos distintos em empresas distintas sem misturar escopos.
2. **Várias cotas de consórcio:** ficha lista cada `nr_contrato`, `nr_grupo` e `nr_cota`; totais do dashboard contam contratos/cotas e CPF/CNPJ em separado.
3. **Participação acionária repetida entre competências:** não somar linhas mensais como aquisição. O consolidado atual mantém essas linhas na trilha e deixa os valores Ether Nexus fora do subtotal até existir uma chave operacional comprovada.
4. **Aquisições com valor igual:** igualdade de valor não deduplica operações. Requer chave de participação/contrato ou confirmação operacional.
5. **Aporte/retirada de condomínio:** a tela mantém saldos e datas por linha; diferença de saldo não é rotulada como aporte/saque confirmado sem evento correspondente.
6. **Título Privado/Cessão de Crédito:** a ficha lista cada vínculo e instrumento conforme o produto/origem. Não fundir contratos por CPF ou valor.
7. **Serviço encerrado e cliente em validação:** o status de cada contrato permanece visível sem reclassificar o cadastro geral. Uma pendência de identidade fica em revisão.
8. **Usuário sem permissão de valores:** SQL da ficha e do dashboard condiciona montantes, valores de crédito e parcelas à permissão; a validação de comportamento com uma conta real sem permissão ainda depende de acesso a essa conta.

Esta documentação descreve a regra implementada e a fonte consultada; não transforma lacunas de integração em zero, contrato encerrado ou posição financeira estimada.
