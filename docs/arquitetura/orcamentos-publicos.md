# Solicitação externa e acompanhamento de orçamentos

**Status:** arquitetura funcional aprovada para orientar implementação. Este documento descreve o desenho; código, migrações do Supabase e configuração de provedores são etapas posteriores.

## Objetivo

Permitir que solicitantes externos enviem pedidos de orçamento por um formulário compartilhado diretamente, acompanhem o andamento por um link privado e recebam uma resposta com os arquivos e anotações que a equipe liberar.

A nova camada complementa o módulo interno de Orçamentos. Ela mantém separado o ciclo externo do solicitante e o ciclo de cotação de fornecedores, aprovação e lançamento no contas a pagar.

## Decisões confirmadas

- O formulário é acessível a qualquer pessoa que receba o link. A página de solicitação não expõe dados de outros solicitantes.
- Uma pessoa pode incluir vários pedidos em um envio. Nome, telefone e e-mail são compartilhados pelo envio; cada pedido tem seus próprios dados de obra, materiais, prazo e urgência.
- Nome, telefone e e-mail são obrigatórios.
- Obras: Ether Nexus, Grão, World Gym e Outro. A opção Outro exige especificação.
- A descrição de itens e quantidades é obrigatória e não terá limite de caracteres apresentado ao solicitante.
- Tipos de material são obrigatórios e aceitam seleção múltipla: Hidráulico, Elétrico, Alvenaria/Construção, Pintura, Revestimento/Acabamento, Climatização, Esquadrias, Iluminação, Ferramentas e Outro. Outro exige especificação.
- Andares aceitam seleção múltipla e são obrigatórios quando a obra selecionada é Ether Nexus: Subsolo, Térreo e do 1º ao 5º andar.
- Loja recomendada e observações são opcionais.
- Urgência é obrigatória: Baixa, Normal, Alta ou Crítica.
- A data desejada é obrigatória. Um campo opcional permite explicar o prazo.
- Após o envio, a pessoa recebe um link exclusivo para acompanhar os pedidos daquele envio. Uma nova submissão cria outro link.
- A página de acompanhamento mostra etapas públicas. As mensagens automáticas são enviadas na confirmação e quando a resposta estiver disponível, por e-mail e WhatsApp.
- A equipe escolhe explicitamente quais arquivos e anotações serão compartilhados. Arquivos internos nunca são publicados automaticamente.

## Experiência do solicitante

### Envio

O link de entrada abre um formulário externo sem login. Cada pedido é preenchido em um cartão repetível; “Adicionar outra solicitação” cria outro cartão sem apagar os dados de contato.

Campos de cada cartão:

| Campo | Regra |
|---|---|
| Obra | Obrigatório; Ether Nexus, Grão, World Gym ou Outro |
| Especificação de Outra obra | Obrigatória quando Obra = Outro |
| Itens e quantidades | Texto livre obrigatório, sem limite visível no campo |
| Tipo de material | Seleção múltipla obrigatória; Outro pede especificação |
| Andares | Seleção múltipla; obrigatória apenas para Ether Nexus |
| Data desejada | Obrigatória |
| Explicação do prazo | Opcional |
| Urgência | Obrigatória: Baixa, Normal, Alta ou Crítica |
| Loja recomendada | Opcional |
| Observações | Opcionais |

Nome, telefone e e-mail são informados uma vez por envio e todos são obrigatórios. O telefone deve ser normalizado para uso no WhatsApp.

A confirmação apresenta o link de acompanhamento, enviado também pelos dois canais. O link acompanha todos os cartões daquele envio; uma submissão futura terá outro link.

O campo de descrição não terá limite de produto. O endpoint ainda imporá limites técnicos para o tamanho total da requisição. O fluxo de anexos também não terá um limite fixo de quantidade definido pelo produto, mas terá limites técnicos de tamanho por arquivo e de capacidade.

### Acompanhamento

A página privada lista somente os pedidos associados ao token do envio. Ela apresenta a etapa pública, a data desejada e a urgência; quando liberada, apresenta também a resposta e os arquivos compartilhados.

O token será aleatório, de alta entropia e armazenado no banco somente como hash. O link funciona como uma credencial: qualquer pessoa a quem o solicitante o encaminhar poderá ver aquele envio. A página não permitirá busca por telefone, e-mail ou número sequencial de pedido.

Etapas públicas propostas:

1. Recebido
2. Em análise
3. Cotando
4. Preparando resposta
5. Disponível para visualizar
6. Encerrado

A equipe pode usar etapas internas mais detalhadas. A interface externa não mostra comentários internos, nomes de fornecedores, valores ainda não liberados ou outros dados internos.

## Atendimento interno

O quadro reúne Ether Nexus, Grão, World Gym e pedidos de Outra obra. Permite filtrar por obra, etapa, responsável e urgência. A ordenação inicial prioriza pedidos vencidos, depois a data desejada e, em caso de empate, a urgência.

Pedidos de Outra obra entram em triagem e recebem uma empresa responsável antes de iniciar a cotação. O módulo Orçamentos deve ser habilitado para World Gym; hoje o registro do portal o oferece somente para Ether Nexus e Grão.

Quando um pedido começa a cotação, a equipe liga o registro externo a um orçamento interno. A descrição livre pode ser revisada e convertida em itens estruturados para aproveitar importação de planilhas, mapa de cotação por item, comparação de fornecedores, aprovação e lançamento no contas a pagar.

A conclusão da cotação interna e a publicação da resposta externa são ações distintas. A equipe revisa as anotações e seleciona os arquivos compartilháveis antes de publicar. A publicação move a etapa pública para “Disponível para visualizar” e agenda os avisos de e-mail e WhatsApp.

## Arquitetura lógica

O modelo abaixo é conceitual; nomes e tipos finais devem seguir o banco ERP existente.

- **Lote de solicitações:** uma submissão, seus dados de contato, origem, datas e hash do token de acompanhamento.
- **Solicitação:** um cartão individual relacionado ao lote, com obra, especificação de Outra obra, texto dos itens, categorias de material, andares, loja, prazo, urgência, observações, etapas interna e pública, empresa atribuída e responsável.
- **Eventos da solicitação:** histórico de mudanças, comentários internos e eventos que podem ser exibidos externamente. A visibilidade é explícita.
- **Resposta publicada:** texto preparado pela equipe, autor e data de publicação.
- **Arquivos da solicitação:** metadados, caminho privado de armazenamento, solicitação relacionada e sinalização explícita de compartilhamento.
- **Orçamento interno relacionado:** referência opcional ao orçamento existente quando a cotação interna começar.
- **Fila de notificações:** canal, destinatário, tipo de evento, estado de envio, chave de idempotência, tentativas e último erro.

Cada cartão fica isolado para acompanhamento e atendimento. O lote compartilha contato e link privado. Associar uma solicitação a um orçamento interno não publica automaticamente os dados do orçamento.

## Integração com o sistema atual

O repositório já tem fluxo interno em Orçamentos: entrada, solicitação e recebimento de cotações, análise, aprovação e lançamento no contas a pagar. A proposta adiciona o ciclo externo do solicitante e mantém separado o ciclo interno de cotação.

Referências atuais:

- [Portal e módulos por empresa](../../src/erp/modulos/portal.ts) — Orçamentos está registrado para Ether Nexus e Grão; World Gym precisa ser habilitado.
- [Módulo interno de Orçamentos](../../src/erp/modulos/orcamentos/index.ts) — quadro, prioridades, prazo, fornecedores, anexos, itens, comparação e contas a pagar.
- [Arquitetura do ERP](../../src/erp/README.md) — banco Supabase no schema ERP via conexão de servidor.
- [Entrada pública do Comercial](../../src/app/api/comercial/input/route.ts) — referência existente para rota de entrada externa.

## Supabase, arquivos e segurança

O ERP usa o schema ERP do Supabase e a conexão de servidor indicada por ERP_DATABASE_URL. Antes de implementar tabelas, deve-se conferir o esquema implantado e o processo de migração existente. O README do ERP informa que as migrações são administradas fora das migrações versionadas do frontend. A implementação deve estender o banco correto, sem criar outro conjunto de tabelas em outro schema por suposição.

A página pública não recebe credenciais administrativas nem faz leitura direta das tabelas internas. A criação passa por um endpoint de servidor com validação. O endpoint de acompanhamento valida o token e retorna somente campos públicos. Rotas públicas devem ser liberadas no controle de acesso do app de forma restrita.

Os arquivos ficam em armazenamento privado. Downloads publicados passam por autorização baseada no token ou por links assinados de curta duração. O marcador de compartilhamento é obrigatório e falso por padrão. Notas internas e texto de resposta ao solicitante são registros distintos.

Como o link de entrada pode ser encaminhado, o endpoint terá proteção contra abuso, como limitação de frequência e mecanismo anti-spam. Tokens de acompanhamento não devem aparecer em logs, métricas, páginas indexadas ou mensagens de erro.

O módulo atual impõe limites de quantidade e tamanho em alguns caminhos de upload. Para atender ao requisito de não limitar o número de arquivos do produto, a implementação deve remover limites fixos de contagem e definir limites técnicos de tamanho por arquivo e por envio. Propostas de fornecedores existentes continuam privadas até serem selecionadas para compartilhamento.

## Notificações e automação futura

Toda notificação é registrada em uma fila durável antes do envio. Adaptadores de e-mail e WhatsApp processam a fila, registram sucesso ou falha e permitem novas tentativas sem duplicar mensagens.

Eventos automáticos:

- Confirmação do envio, com o link de acompanhamento.
- Resposta disponibilizada, com o mesmo link.

Mudanças intermediárias ficam visíveis na página, sem gerar mensagem automática. O futuro agente de WhatsApp deve usar uma API de operações específicas, com autenticação, escopo por solicitação e auditoria. A API poderá localizar solicitações, anexar propostas recebidas, preparar resposta e solicitar publicação; a publicação segue a regra de revisão definida pela equipe.

## Sequência de implementação

1. Verificar o banco ERP implantado, a estratégia de migração e o armazenamento antes de definir DDL.
2. Criar tabelas e índices para lotes, solicitações, eventos, respostas, arquivos e notificações, com permissões mínimas.
3. Habilitar World Gym no registro do módulo e criar a fila interna de solicitações externas.
4. Implementar formulário público, cartões repetíveis, validação e confirmação.
5. Implementar token e página de acompanhamento com projeção de dados públicos.
6. Implementar anexos privados, seleção de arquivos compartilháveis e resposta publicada.
7. Integrar notificações de e-mail e WhatsApp com histórico e tentativas.
8. Avaliar a integração do agente de WhatsApp usando a API restrita.

Cada etapa que altera código, banco, credenciais ou serviços externos precisa de aprovação antes de ser executada.

