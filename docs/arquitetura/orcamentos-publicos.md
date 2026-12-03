# Solicitações de orçamento e acompanhamento

**Estado:** correções implementadas no código local; migração preparada, ainda não aplicada no Supabase de produção. Publicação do portal também pendente.

## Objetivo

Receber pedidos de orçamento por um formulário externo e atendê-los junto com os orçamentos internos na mesma trilha do Kanban. Cada solicitação mantém um link privado para que a pessoa acompanhe somente os pedidos daquele envio.

## Regras confirmadas

- Qualquer pessoa com o link pode preencher o formulário. O formulário não revela informações de outras pessoas.
- Nome, telefone com DDD e e-mail são obrigatórios.
- Cada envio pode conter vários pedidos. Cada pedido tem cartão e etapa próprios; o link daquele envio acompanha todos esses cartões.
- Um novo envio cria um novo link. Os links anteriores permanecem válidos; o servidor não aplica prazo de expiração. O link depende de o segredo de assinatura permanecer estável e do registro continuar no banco.
- Obras: Ether Nexus, Grão, World Gym e Outra obra. Outra obra exige descrição.
- Itens e quantidades são texto obrigatório sem limite de produto apresentado ao solicitante. O tamanho total da requisição continua sujeito ao limite técnico do servidor.
- Materiais são obrigatórios, aceitam múltipla escolha e incluem Hidráulico, Elétrico, Alvenaria/Construção, Pintura, Revestimento/Acabamento, Climatização, Esquadrias, Iluminação, Ferramentas e Outro. Outro exige descrição.
- Os andares aceitam múltipla escolha e só são obrigatórios para Ether Nexus. A validação exige pelo menos um andar, sem obrigar uma caixa específica como Subsolo.
- Prazo desejado e urgência (Baixa, Normal, Alta ou Crítica) são obrigatórios. Explicação do prazo, loja recomendada e observações são opcionais.
- E-mail está em espera. Avisos por WhatsApp continuam condicionados ao consentimento explícito; mudanças de etapa aparecem no acompanhamento sem mensagens automáticas.

## Fluxo da pessoa solicitante

1. A pessoa preenche seus dados de contato e um ou mais pedidos no formulário público.
2. A confirmação mostra o link privado do envio e permite copiá-lo.
3. O acompanhamento lista somente os pedidos desse envio, suas etapas atuais do Kanban e, depois de disponibilizadas pela equipe, as propostas e os detalhes da resposta.
4. Ao solicitar outro orçamento em outro envio, recebe outro link. Cada página anterior continua funcionando.

O token fica no fragmento da URL e é enviado ao servidor somente no corpo de requisições POST. A página mantém o token no endereço para permitir reabertura e atualização. Respostas privadas usam no-store e no-referrer para evitar cache e vazamento por referenciador.

## Atendimento no portal

- A equipe acessa um único quadro geral de Orçamentos. Cartões internos, pedidos externos e Outra obra aparecem nas mesmas colunas existentes.
- O quadro geral respeita o acesso às obras do usuário e oferece filtros por obra, prioridade, responsável e busca. Outra obra fica na visão de todas as obras; como ainda não tem empresa atribuída, não aparece quando uma obra específica é filtrada.
- World Gym participa do mesmo módulo. O link antigo da fila de solicitações direciona para o quadro geral.
- Arrastar um pedido externo atualiza a etapa registrada e exibida à pessoa solicitante. A coluna Lançado no contas a pagar continua sendo alimentada pelo fluxo financeiro existente, não por arrasto.
- A página de um pedido não pede à equipe para preencher empresa, responsável ou etapa. Ela mostra o pedido exatamente na sequência dos campos do formulário, com textos e quebras de linha preservados.
- A equipe tem uma área de resposta com seleção múltipla de arquivos PDF, Word e Excel, mais um campo de detalhes. Um único envio disponibiliza os arquivos anexados e o texto ao solicitante.
- Anexos enviados pela pessoa permanecem privados. Somente arquivos de proposta anexados pela equipe dentro da resposta são disponibilizados pela ação explícita. Arquivos existentes e notas internas não são expostos automaticamente.
- Cada arquivo pode ter até 15 MB e cada envio técnico até 48 MB; não existe limite de quantidade definido pelo produto. O endpoint público também tem limite técnico para o corpo total da requisição.

## Dados e integração

O ERP conecta ao schema erp do projeto Supabase servopa-integrations por meio do servidor. As tabelas atuais de lotes, solicitações, eventos, anexos e notificações continuam sendo usadas. A mudança acrescenta kanban_status à tabela de solicitações, com índice para obra, etapa, prazo e urgência. A migração faz o preenchimento inicial das etapas com base nos estados já registrados.

Arquivos ficam em armazenamento privado do ERP. O token de acompanhamento é de alta entropia; o banco guarda um identificador não autenticador e o hash do token. O segredo ERP_PUBLIC_TOKEN_SECRET (ou ERP_SESSION_SECRET como fallback) deve permanecer estável para preservar os links já enviados.

A fila antiga de e-mail é marcada como ignorada pelo worker e não volta a ser enviada. O worker continua processando somente os avisos por WhatsApp autorizados. E-mail pode ser reativado em uma etapa futura com configuração, testes e aprovação próprios.

## Arquivos relacionados

- Portal e permissões por empresa: src/erp/modulos/portal.ts
- Kanban e orçamento interno: src/erp/modulos/orcamentos/index.ts
- Formulário, acompanhamento e atendimento público: src/erp/modulos/orcamentos/publicos.ts
- Migração aditiva preparada: supabase/migrations/20261203140000_erp_orcamentos_kanban.sql
- DDL original do módulo público: docs/ERP_ORCAMENTOS_PUBLICOS_DDL_REVIEW.sql

## Aplicação e publicação

O código e a migração precisam chegar juntos ao ambiente para que a aplicação não consulte uma coluna ainda inexistente. Esta entrega prepara os arquivos e valida o comportamento local. Aplicar a migração no Supabase remoto e publicar a aplicação em produção são operações separadas que exigem autorização específica.

O primeiro teste após essas operações deve confirmar: envio de Ether Nexus com um andar diferente de Subsolo; gravação do pedido; exibição no quadro geral; mudança de etapa por arrasto; atualização do acompanhamento ao reabrir o mesmo link; e publicação de uma proposta sem enviar e-mail.
