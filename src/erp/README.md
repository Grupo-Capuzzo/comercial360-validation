# ERP do Grupo Capuzzo (área do Fernando) — `/erp`

Versão online do app que rodava em Flask no computador do Fernando (Condomínios, Finanças,
Contratos, Operação, Plano de ação). Mesmo layout e mesmas funções; só mudou o formato.
Nenhum arquivo existente do site foi alterado — só arquivos novos (e 3 dependências no package.json).

## Endereços
| Caminho | O que é |
|---|---|
| `/login-grupo` | Login do portal do Grupo (Supabase Auth — o mesmo login do site) |
| `/erp/grupo` | Empresas do Grupo → módulos |
| `/erp/` | Condomínios de Investimento (Capuzzo Assessoria) |
| `/erp/financas/<empresa>/` | Finanças |
| `/erp/contratos/` | Contratos |
| `/erp/operacao/<empresa>/...` | Demandas e chamados |
| `/erp/central/plano` | Plano de ação (administradores) |
| `/auth/contrato/<token>` | Assinatura pública de contratos (sem login) |
| `/login-grupo/static/...` | CSS, JS e logos |

`/login-grupo` e `/auth/contrato` ficam fora de `/erp` porque o `src/proxy.ts` libera sem login só
caminhos que começam com `/login` e `/auth`.

## Variáveis de ambiente (Hostinger → configurar no painel; NUNCA no código)
| Variável | Valor |
|---|---|
| `ERP_DATABASE_URL` | `postgresql://erp_app.<ref>:<senha>@<host do pooler>:5432/postgres` (Supabase → Connect → Session pooler, usuário `erp_app`; servidor Node.js persistente na Hostinger) |
| `ERP_SESSION_SECRET` | texto aleatório longo (assina o cookie de sessão do ERP) |
| `SUPABASE_SECRET_KEY` | chave secreta do Supabase (só servidor) — usada para criar usuários e trocar senhas no portal |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | as que o site já usa |

Na Hostinger, use o **Session pooler**. O Supabase documenta que o pipelining do `postgres.js` no shared transaction pooler (porta 6543) pode deixar consultas pendentes ou retornar linhas desencontradas. `prepare: false` não elimina esse problema. Referência: https://supabase.com/docs/guides/database/postgres-js. Evidências e procedimento: `docs/ASSESSORIA_HTTP500.md`. Não troque usuário, senha ou projeto ao ajustar o modo de conexão.
| `ERP_SEM_AGENDADOR` | opcional: `1` desliga a sincronização automática do Omie |

| ERP_PUBLIC_URL | origem HTTPS pública do portal, usada para montar links de acompanhamento |
| ERP_PUBLIC_TOKEN_SECRET | segredo aleatório longo para derivar tokens públicos; se ausente, usa ERP_SESSION_SECRET |
| ERP_ORCAMENTOS_WORKER_SECRET | segredo Bearer para o worker agendado da fila de notificações |
| WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID | credenciais do WhatsApp Business Cloud API |
| WHATSAPP_TEMPLATE_ORCAMENTO_RECEBIDO / WHATSAPP_TEMPLATE_ORCAMENTO_RESPOSTA | nomes de templates aprovados com duas variáveis de corpo: nome e link |
| WHATSAPP_TEMPLATE_LANGUAGE / WHATSAPP_GRAPH_API_VERSION | opcionais; padrão pt_BR e v27.0 |

## Banco
Schema `erp` do Supabase (cópia 1:1 das tabelas do SQLite). O app conecta com o role `erp_app`
(search_path = erp, acesso só ao schema erp via política RLS). Migrações: `docs` do Fernando / Supabase.

## Solicitações externas de orçamento

- Formulário público: /auth/contrato/orcamentos. O quadro geral /erp/orcamentos/geral reúne orçamentos internos, pedidos de Ether Nexus, Grão e World Gym e pedidos de Outra obra, respeitando o acesso de cada usuário. O endereço antigo /erp/orcamentos/solicitacoes redireciona para o quadro.
- Cada envio do formulário recebe link privado próprio; todos os pedidos daquele envio ficam disponíveis nele. Um novo envio gera outro link, sem invalidar o anterior. O token permanece no fragmento da URL, é enviado ao servidor somente no corpo de chamadas POST e depende de ERP_PUBLIC_TOKEN_SECRET permanecer estável.
- A equipe visualiza o pedido na sequência e na formatação do formulário. Na tela do pedido, pode anexar arquivos PDF/Word/Excel e escrever os detalhes que serão disponibilizados. A publicação é explícita; anexos enviados pela pessoa solicitante permanecem privados.
- O esquema inicial está aplicado ao schema `erp` do projeto Supabase `servopa-integrations` nas migrações `20261202175436_erp_orcamentos_publicos` e `20261202175816_erp_orcamentos_publicos_fk_indexes`; o SQL registrado está em docs/ERP_ORCAMENTOS_PUBLICOS_DDL_REVIEW.sql. A migração aditiva `20261203140000_erp_orcamentos_kanban.sql`, que cria e preenche `kanban_status`, foi aplicada ao projeto em 03/12/2026.
- A fila grava cada aviso antes do envio e registra sucesso, tentativas e falhas. O after() tenta processar após o envio da página; configure um agendador externo para chamar POST /auth/contrato/orcamentos/worker com Authorization: Bearer <ERP_ORCAMENTOS_WORKER_SECRET> e repetir tentativas pendentes.
- O e-mail está em espera e o worker ignora envios antigos desse canal. Avisos por WhatsApp continuam condicionados ao consentimento explícito e a templates aprovados na Meta; a página privada permite desativar avisos futuros.
- A integração usa o endpoint e o formato de template da [Cloud API oficial da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/); só é possível enviar templates aprovados, conforme a [referência de templates](https://developers.facebook.com/docs/whatsapp/api/messages/message-templates/interactive-message-templates/).
- O formulário limita o corpo da requisição de Orçamentos a 50 MB; cada arquivo público a 15 MB e o conjunto de anexos a 48 MB. Uploads internos do módulo também não cortam mais o número de arquivos; continuam sujeitos a 50 MB por envio e aos limites individuais já definidos em cada fluxo.
- O marcador de compartilhamento é falso por padrão. Somente arquivos de proposta anexados pela equipe na resposta e o texto publicado ficam visíveis no acompanhamento.

## Como funciona (para manutenção)
- `src/erp/templates/` — os templates Jinja originais; `node tools/erp/gerar_templates.mjs` gera `templates.gen.ts`.
- `src/erp/core/` — "Flask" em TypeScript (rotas, url_for, sessão, flash), Jinja via nunjucks, banco (postgres).
- `src/erp/base/`, `src/erp/modulos/` — a lógica de cada arquivo .py original, com os mesmos nomes de funções.
- `src/app/erp/[[...rota]]/route.ts` (e `login-grupo`, `auth/contrato`) — entrada do Next.js.
