# Entrega de 10/12/2026

## Painel executivo

O erro foi reproduzido na sessão autenticada: `/api/crm/geral?kind=executive` retornava indisponibilidade e os logs PostgreSQL registravam `statement timeout`. A consulta repetia a validação de sessão/empresa por produto em três camadas. As migrações preservam os controles de acesso, materializam as empresas autorizadas, reaproveitam esse conjunto para os produtos, desativam JIT somente nessas funções e agregam a vigência D4 antes do JOIN.

O resultado completo foi comparado antes/depois excluindo apenas `generated_at`: igualdade exata, hash `765d2e6a019cb44fb690a050f2c10b8d`, sete filiais. Medição após otimização: 1.622 ms. O dashboard voltou a carregar no navegador autenticado em produção após a atualização do banco.

## Clientes

A situação comercial considera os produtos visíveis no escopo, enquanto `em_validacao` é apresentado como “Cadastro a conferir”. O motivo da origem fica na ficha. O caso Magali foi conferido: consórcio ativo; D4 informou “sem contrato calculável” para o cadastro; nenhuma pendência de campo listada. O cadastro da origem não foi sobrescrito.

Ativos e inativos usam comparação explícita de status, corrigindo a regra antiga que encontrava `ativ` também em `inativo`. Inativos, cancelados e encerrados ficam vermelhos na lista e no detalhe. A mudança é compartilhada pelo CRM Geral e pelos CRMs das filiais.

## Treinamentos

Sete manuais internos e oito referências oficiais de ferramentas, com catálogo e leitor autenticado. BPO de Ámyna/BP Engenharia, Quattro e 061/MKTG na Terceiriza Fácil. Grão retirada da vitrine e do onboarding institucional atual. Ver `TREINAMENTOS_ONBOARDING.md`.

## Gerador de propostas

Primeira etapa interna em `/consorcio/propostas`, com acesso pelo Dashboard e pelas oportunidades de Consórcio. Reutiliza módulos de cálculo do ZIP, lê ofertas do snapshot operacional e preserva as parcelas oficiais. Versões ficam vinculadas à oportunidade existente; o reenvio da mesma requisição não cria outra proposta. O sistema anterior permanece acessível enquanto a paridade das funções avançadas é concluída.

Os comparativos completos, campanhas/cartas manuais, ranking de assembleias, simulação de investimento e combinações automáticas ainda exigem migração e validação antes da desativação do gerador anterior. A emissão do contrato continua no sistema oficial Servopa.

## Verificação

Build de produção e TypeScript; testes de autorização do CRM (incluindo sessão revogada e filial alheia); regras de status; motivo da validação; isolamento dos manuais; propostas com valores da fonte, seguro obrigatório, idempotência e bloqueio de gravações sem permissão. PDF sintético utilizado na inspeção, sem criar venda ou proposta de teste em produção.
