# Solicitações de orçamento

## Objetivo

Receber pedidos externos em um formulário, registrar pedidos feitos pela equipe com os mesmos campos e atender ambos no Kanban de Orçamentos. Cada envio externo mantém um link privado de acompanhamento.

## Dados coletados

Nome, telefone, e-mail, obra, itens e quantidades, tipos de material, data desejada e urgência são obrigatórios. A pessoa também pode informar andares — obrigatórios somente para Ether Nexus —, explicar o prazo, sugerir uma loja e acrescentar observações.

As obras disponíveis são Ether Nexus, Grão, World Gym e Outra obra. Materiais aceitam múltiplas escolhas. O texto de itens preserva as quebras de linha e não tem um limite de produto apresentado no formulário.

A equipe pode registrar um pedido pelo botão “Novo orçamento”. Esse formulário usa os mesmos campos e aceita arquivos de referência. A etapa inicial vem da coluna em que o cartão foi criado; a pessoa que preenche não informa responsável ou empresa.

## Proteção contra duplicatas

Um pedido só é bloqueado quando todos os dados de contato, campos da solicitação e anexos coincidem com outro pedido recebido nas últimas 24 horas. A comparação também cobre solicitações recentes registradas antes da ativação dessa proteção. Se qualquer campo ou arquivo for diferente, o envio é permitido.

## Kanban e atendimento

- Pedidos internos e externos aparecem nas mesmas colunas do Kanban.
- Cartões podem mudar de etapa por arrasto ou por um seletor de etapa.
- A etapa do Kanban atualiza o acompanhamento do pedido.
- Cartões podem ser arquivados e restaurados, sem apagar o histórico.
- O detalhe mostra as informações do formulário em ordem, com textos e quebras de linha preservados.
- A equipe anexa uma ou mais propostas e escreve os detalhes da resposta. Um arquivo só fica visível à pessoa solicitante quando a equipe o compartilha na resposta.
- Respostas internas e etapas de trabalho não são mostradas como avisos técnicos no formulário ou no acompanhamento.

## Propostas, fornecedores e contas a pagar

- Cada solicitação externa pode ter até quatro propostas. Cada opção registra fornecedor, valor total, condições/comentários e seus próprios anexos PDF, Word ou Excel. Não há limite de quantidade de arquivos; cada envio de anexos aceita até 15 MB por arquivo e 48 MB no total.
- O campo “Loja recomendada” do formulário é apenas uma indicação do solicitante. Ele permanece separado dos fornecedores usados nas propostas e dos cadastros financeiros.
- A lista pesquisável do formulário vem da tabela erp.orc_lojas_recomendadas, um catálogo independente do cadastro financeiro. O catálogo contém nomes e aliases, sem CPF/CNPJ; aliases preenchem o nome canônico e valores fora da lista continuam permitidos. Polar Tintas permanece fora até a confirmação da unidade.
- O fornecedor de cada proposta é selecionado no cadastro mestre **Finanças → Cadastros → Clientes e fornecedores**, filtrado pela empresa da obra e pelos tipos fornecedor/ambos. O pedido externo não cria cópia nem cadastro paralelo do fornecedor.
- Na gestão da solicitação, propostas salvas aparecem recolhidas com fornecedor, valor, anexos e estado de compartilhamento; editar reabre o formulário. A próxima proposta (até quatro) só é aberta quando a equipe pede. Salvar nunca publica automaticamente.
- O cadastro rápido de fornecedor reutiliza `financas_pessoas`, limitado à empresa vinculada e a usuários com acesso ao módulo Financeiro. CPF/CNPJ é opcional, mas validado quando informado; documentos duplicados oferecem o registro existente. Sem documento, um nome igual gera aviso e a equipe pode escolher o cadastro atual ou confirmar outro fornecedor. A indicação de loja continua separada.
- Uma proposta e seus anexos só aparecem no link privado depois de serem disponibilizados explicitamente. A consulta e o download verificam o token do envio, a solicitação, o orçamento vinculado e a empresa do fornecedor.
- Ao remover um anexo de proposta já publicada, a proposta inteira sai temporariamente do acompanhamento e precisa ser disponibilizada novamente; isso impede que um arquivo desatualizado continue sendo apresentado como parte da proposta vigente.
- Ao escolher uma proposta no acompanhamento, a escolha é gravada no pedido e como cotação vencedora do orçamento interno; o cartão externo passa para “Aprovado”. O solicitante pode trocar a escolha enquanto o orçamento não foi lançado no contas a pagar.
- O lançamento financeiro usa o mesmo `pessoa_id` da cotação vencedora, sem recadastrar o fornecedor. A geração das parcelas e a mudança do orçamento/pedido para “Lançado no contas a pagar” são feitas em uma transação com bloqueio do orçamento, evitando duplicidade em cliques simultâneos.
- Depois do lançamento, a escolha e as propostas ficam bloqueadas e o acompanhamento mostra a etapa de encerramento. Mensagens do solicitante ficam registradas como comentários compartilhados daquele pedido.

### Estrutura de dados

As propostas reutilizam `erp.orc_cotacoes`; a identificação de compartilhamento fica em `compartilhada_em`. `erp.orc_pub_solicitacoes.cotacao_escolhida_id` registra a escolha do cliente e `erp.orc_pub_anexos.cotacao_id` liga cada arquivo a uma proposta. O índice único parcial em `orc_pub_solicitacoes.orcamento_id` garante um orçamento interno por pedido externo. A migration correspondente está em `supabase/migrations/20261211161245_orcamento_propostas_fornecedores.sql`.

Essa migration é somente o artefato local versionado. O `supabase/README.md` registra que conciliar o histórico e aplicar migrations ao banco hospedado exige autorização separada; nenhum SQL de produção é executado pelo build ou pelo CI.

## Acompanhamento e avisos

Cada envio externo recebe seu próprio link privado. Um novo envio gera outro link e não invalida os anteriores. Cada link exibe somente os pedidos daquele envio.

A pessoa recebe e-mail quando o pedido é recebido e quando a resposta fica disponível. Avisos por WhatsApp dependem de consentimento. Mudanças de etapa ficam disponíveis na página de acompanhamento, sem disparar uma mensagem a cada movimentação.

## Dados e manutenção

As solicitações, seus dados de acompanhamento, anexos e respostas são mantidos no armazenamento de dados do portal. A compilação do site regenera automaticamente os templates a partir dos arquivos de interface para que as alterações acompanhem a publicação.

## Conferência após publicação

- Enviar um pedido Ether Nexus escolhendo um andar diferente de Subsolo.
- Confirmar que um pedido interno aparece no Kanban e que seus campos estão legíveis no detalhe.
- Mover um cartão por arrasto e pelo seletor de etapa.
- Arquivar e restaurar um cartão.
- Confirmar que um pedido idêntico é bloqueado por 24 horas e que uma solicitação com um campo diferente é aceita.
- Conferir o recebimento do e-mail de confirmação e do aviso de resposta pronta.

