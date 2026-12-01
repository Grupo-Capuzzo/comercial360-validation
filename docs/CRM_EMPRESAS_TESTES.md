# Validação — CRM por empresa
Data: 01/12/2026. Base rebased sobre main 0c78e521. Suite local usa PostgreSQL PGlite em memória.

| Verificação | Resultado |
| --- | --- |
| Typecheck tsc --noEmit | Aprovado após rebase |
| Build next build --webpack / Next 16.3.8 | Resultado local inconclusivo: não foi possível obter o encerramento do primeiro processo e a repetição foi bloqueada por outra compilação ativa. O check do preview será a confirmação final |
| Suíte CRM/HTTP | 32 testes aprovados, 0 falhas |
| Suíte ampliada Node (CRM, Comercial, Financeiro, Jurídico, recuperação e diagnóstico) | 141 testes aprovados, 0 falhas |
| Migration e rollback | Executados em PGlite em memória; matriz de 12 produtos, 2 vínculos pendentes, grants de leitura e restauração de catálogo/dados exercitados |
| git diff --check | Aprovado |
| Banco Supabase ativo | Migração e conferência de produção autorizadas; aplicação em andamento |
| Navegador / publicação Hostinger | Aguardando check do preview e implantação autorizada |

O ensaio CRM cobre mapeamento pendente, autorização ERP/Portal/CRM, consolidação restrita, cliente compartilhado sem duplicação, oportunidades/tarefas/leads/produtos, IDs forjados, múltiplos IDs no mesmo payload, views/RPCs antigas, RLS em tabelas REST, mascaramento de valores, auditoria original representativa, escrita revogada, sessão revogada, empresa inativa, revogação de módulo/empresa, paginação e preservação de registros no rollback. Os testes HTTP verificam os handlers/proxy reais com serviços simulados, incluindo status 403, no-store, negação de origem externa e preservação de recuperação de senha.

O fixture SQL usa assinaturas e funções legadas representativas e a estrutura da matriz de empresas, mas não reproduz todas as funções de produção. Os testes locais não conectam ao banco ativo. A conferência pós-migração será feita no Supabase e no portal publicados.

O lint completo continua falhando em arquivos idênticos à main, conferidos por git diff --exit-code:
- src/erp/base/dec.ts: prefer-const.
- src/erp/base/pyextra.ts: no-this-alias.
- src/erp/core/jinja.ts: prefer-rest-params.
- src/erp/core/py.ts: prefer-const.
- src/erp/modulos/titulos/index.ts: prefer-const.
- src/erp/templates.gen.ts: ban-ts-comment.

As verificações e pendências de publicação estão detalhadas em CRM_EMPRESAS_DIAGNOSTICO.md. A entrega permanece Draft e não deve ser publicada antes da homologação.
