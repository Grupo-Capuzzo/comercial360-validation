# Cazu, SLA e notificações do Comercial 360

## Regra operacional

- A Cazu (Hermes) pode receber e registrar leads 24 horas por dia.
- O prazo do especialista conta somente no horário padrão de 09:00 a 18:00, `America/Sao_Paulo`, de segunda a sexta. Um lead recebido fora desse período começa a contar às 09:00 do próximo dia útil.
- A mensagem de WhatsApp continua sendo responsabilidade da Cazu. O CRM registra o evento como `delegated` para impedir uma segunda mensagem automática.
- E-mail, push e aviso interno entram em `crm.notificacoes_outbox` com chave idempotente por lead e canal. O dispatcher (n8n, Trigger.dev ou worker equivalente) deve retirar os itens pendentes, atualizar tentativas e registrar sucesso/erro.

## O que já está preparado no código

- A migration `20261208161932_crm_cazu_sla_notifications.sql` cria a configuração de SLA, a função de cálculo em horário comercial, a outbox e o gatilho para leads `Atendimento WhatsApp Cazu`/`hermes`.
- O painel do CRM mostra a regra Cazu 24h, o horário dos especialistas, a quantidade de pendências e o WhatsApp delegado quando a migration estiver publicada.
- O endpoint autenticado `GET /api/crm/{escopo}?kind=notifications` expõe o resumo operacional sem liberar a tabela diretamente.

## Para ligar o envio real

1. Aplicar a migration no projeto Supabase `umvldqzzliqmgkvoedyd` quando o pool de conexão estiver estável.
2. Configurar um dispatcher com `CRM_NOTIFICATION_DISPATCH_SECRET` para consumir a outbox. Ele deve tratar `email`, `push` e `in_app`; não deve reenviar `whatsapp` com `estado = delegated`.
3. Informar o provedor de e-mail e o remetente (`CRM_EMAIL_PROVIDER`, `CRM_EMAIL_FROM`).
4. Para push no navegador, gerar VAPID (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) e registrar a assinatura de cada usuário autenticado.
5. O webhook da Cazu deve manter o identificador externo em `origem_registro_id` ou em `detalhes`, para que o upsert do Hermes continue idempotente.

Enquanto os itens 1–4 não estiverem concluídos, o Portal continua mostrando os leads normalmente e a Cazu continua no WhatsApp; apenas o envio de e-mail/push fica aguardando a fila e as credenciais do dispatcher.
