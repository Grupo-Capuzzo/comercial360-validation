# CRM Geral e CRM por empresa — revisão
Base atualizada após rebase sobre main 0c78e521. Auditoria do banco ativo realizada em 01/12/2026. A aplicação da migração e a publicação foram autorizadas pelo responsável do portal.

## Diagnóstico
- /crm carregava oportunidades e tarefas sem empresa; /comercial/[empresa] validava uma permissão e abria Dashboard sem passar a empresa.
- O menu ERP chamava o UUID comercial de Grupo Capuzzo de CRM Geral. Agora CRM Geral tem a rota /crm; a URL antiga tem apenas redirecionamento autorizado de compatibilidade.
- As views api_comercial têm security_invoker, mas várias delegam a funções SECURITY DEFINER de seguranca_comercial. Somente acrescentar RLS ou filtros React não restringiria essas funções.
- Há três controles independentes: empresas/módulos no ERP, portal_acesso.permissoes e cadastro ativo em comercial_360.crm_usuarios; também há a camada de mascaramento seguranca_comercial.usuarios.
- erp.acesso_comercial concedia leitura comercial em todas as empresas do Portal ao marcar CRM Geral. A administração deixa de chamar essa concessão ampla; a nova autorização lê ERP e permissões existentes a cada requisição. Direitos de empresa e leitura/gravação precisam coincidir. Não há provisionamento automático a partir do Auth.
- O catálogo ERP é definido em src/erp/modulos/portal.ts. Não foi encontrada tabela erp.empresas no catálogo consultado.

## Matriz de correspondência
O responsável confirmou que Grupo Capuzzo significa duas empresas operacionais para os produtos comerciais: Capuzzo Assessoria e Capuzzo Cred. BPO Financeiro pertence à Terceiriza Fácil. Prestação de Serviço permanece no holding e sem mapeamento.

| ERP / slug | Catálogo comercial | Situação |
| --- | --- | --- |
| Capuzzo Assessoria & Consultoria / assessoria | CAPUZZO_ASSESSORIA | Confirmado |
| Capuzzo Cred / cred | CAPUZZO_CRED | Confirmado |
| Ether Nexus / ethernexus | ETHER_NEXUS | Nome e código coincidem |
| Grão / grao | GRAO | Criado no catálogo com o nome da empresa do Portal; sem produto atribuído |
| Hortstufas / hortstufas | HORTSTUFAS | Criado no catálogo com o nome da empresa do Portal; sem produto atribuído |
| Terceiriza Fácil / terceiriza | TERCEIRIZA_FACIL | Confirmado |
| World Gym / worldgym | WORD_GYM | Correspondência apoiada pelo produto ACOES_WORD_GYM |

Os 12 produtos classificados serão associados à empresa confirmada: 10 a Capuzzo Assessoria, Consórcio a Capuzzo Cred e BPO Financeiro a Terceiriza Fácil. Prestação de Serviço (2 vínculos) permanece em Grupo Capuzzo, sem `company_map`, para aparecer como pendência no CRM Geral e sem permitir gravação. Grupo Capuzzo não recebe alias para nenhuma das duas empresas.

Conferência do banco em 01/12/2026: Capuzzo Assessoria 572 vínculos, 4 leads e 1 oportunidade; Capuzzo Cred 139 vínculos, 111 leads, 1 oportunidade e 1 tarefa; Terceiriza Fácil 5 vínculos; Prestação de Serviço pendente 2 vínculos. A contagem atual do banco difere em três vínculos do relatório enviado anteriormente (Agronegócio +1, Construção Civil +1, Saúde Prime +1); a migração não altera os vínculos.

## Implementação
- Workspace reutiliza Dashboard, CrmPage, ClientsPage, ProductsPage e LeadsPage. Interações têm lista própria. Responsáveis e tarefas continuam no pipeline existente.
- O scope chega explicitamente aos serviços; troca de empresa remonta o workspace e limpa o estado anterior. O menu da empresa permanece no escopo e identifica seu nome.
- O atalho Comercial / CRM passa a existir nas sete empresas fixas do Portal, mas só aparece quando o cadastro CRM, a leitura comercial e os acessos ERP da pessoa coincidem. A tela de Administração deixa de conceder leitura ampla em todas as empresas ao marcar CRM Geral.
- API /api/crm/[escopo] valida sessão e contexto no servidor; operações são revalidadas no banco. Respostas privadas usam no-store. O proxy nega links diretos antes do streaming, com HTTP 403.
- As funções originais são copiadas para namespace privado, com EXECUTE revogado dos papéis web. Os contratos originais são substituídos mantendo os mesmos OIDs, para proteger também as views/RPCs preexistentes. As cópias preservam mascaramento, validações e auditoria.
- Políticas RESTRICTIVE acrescentam segregação a leads, produtos, vínculos e clientes, em composição com o RLS existente.
- Usuário somente de empresa não precisa receber CRM Geral. CRM Geral consolida a interseção autorizada, sem assumir um UUID global.
- Cliente mantém cliente_id_global: relacionamentos e indicadores são derivados somente dos vínculos permitidos, sem duplicar a identidade nem reaproveitar agregados globais.
- Empresa não conciliada mostra pendência e não consulta registros. Negócios sem associação comprovada são visíveis para classificação somente ao administrador ERP sem restrição de empresas; não são operáveis. Usuário com empresas restritas não recebe registros de origem incerta.
- produto_id → produtos.empresa_id é a evidência operacional atual. A ausência de produto, vínculo não homologado ou código ambíguo não gera atribuição. Itens/empresas arbitrários no payload são rejeitados. Vendas futuras multiproduto precisam de contrato explícito, incluindo validação de todos os itens, antes da ativação.
- Gravações exigem pode_gravar; não transformam a antiga permissão de leitura em escrita. O contrato de formalização continua obrigatório para fechamento.

## SQL e rollback
Arquivo de migração: supabase/migrations/20261118125652_crm_company_scope.sql.
Rollback: tools/crm-scope/rollback.review.sql.
O ensaio PostgreSQL em memória executa a matriz de dados: cria apenas empresas ausentes, move os 12 produtos aprovados, deixa Prestação de Serviço pendente e adiciona somente permissões de leitura às contas CRM ativas com vínculo ERP. O rollback ensaiado restaura a empresa original dos produtos, remove apenas permissões e registros de catálogo criados pela migração e restaura as funções.

A migração não cria nem copia clientes/oportunidades e não altera permissões de gravação existentes. Ela acrescenta estruturas privadas, proteções, políticas, índices e RPCs. As funções de leitura existentes são preservadas nos mesmos OIDs para manter as views, e o frontend novo depende dos RPCs novos. As rotinas financeiras e jurídicas não são reescritas pelo código da aplicação; as validações ampliadas antes da publicação incluem os testes existentes de Financeiro e Jurídico.

## Comparação dos PRs antigos
PR #4 (codex/commercial-delivery) e #5 (release/portal-v1) foram comparados contra main; nenhum merge, cherry-pick ou cópia foi feito. A comparação completa de #4 contra a main atual contém diferenças em 277 arquivos; a de #5, em 296, incluindo remoção de implementações ERP/Jurídico/Orçamentos atuais. Os arquivos da jornada comercial usados nesta entrega já estavam na main. As branches antigas não são base adequada para esta separação.

## Validações e próximos testes no portal
1. A migração do Supabase ativo e a publicação foram autorizadas em 01/12/2026; a sequência em andamento é validar, aplicar, publicar e conferir as telas reais.
2. O CRM depende da coincidência entre Auth, cadastro CRM ativo, perfil de segurança, empresa e permissão `portal_acesso`. Usuário só recebe leitura nas empresas em que tem vínculo ERP. `pode_gravar` não é elevado.
3. Testar no portal com a conta CRM: CRM Geral, troca entre Assessoria/Cred/Terceiriza, negação de acesso direto sem vínculo e Prestação de Serviço visível como pendência sem gravação.
4. A resposta é paginada em lotes de 200 e o frontend percorre todos os lotes. A camada de compatibilidade ainda agrega os resultados seguros antes do corte por página; para volumes altos, substituir por consulta filtrada/keyset antes da materialização.
5. Chat e saldos agregados antigos sem vínculo empresarial seguem reservados ao administrador com acesso CRM Geral até existir classificação segura.

## Reprodução
npm ci --ignore-scripts
npm run test:crm-scope
npm run typecheck
npm run build

Suíte ampliada (PowerShell):
$env:JURIDICO_TEST_RUNTIME = Join-Path (Get-Location) 'node_modules/@electric-sql/pglite/dist/index.js'
node --test tests/crm-scope/*.test.mjs tests/*.test.mjs tests/commercial/*.test.mjs tests/financeiro/*.test.mjs

O ensaio cria seu próprio PostgreSQL em memória, não lê .env e não conecta ao Supabase. Consultas de diagnóstico reutilizáveis estão em tools/crm-scope/audit.readonly.sql.
