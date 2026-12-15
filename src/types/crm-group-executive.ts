export type CrmGroupStageMetric = {
  code: string;
  name: string;
  count: number;
};

export type CrmGroupObjectiveMetric = {
  objective: string;
  count: number;
};

export type CrmGroupBranchMetric = {
  scope: string;
  name: string;
  customers_total: number;
  customers_active: number;
  products_total: number;
  active_product_links: number;
  leads_total: number;
  leads_new_without_opportunity: number;
  leads_in_funnel: number;
  leads_not_converted: number;
  open_opportunities: number;
  proposals: number;
  won_in_period: number;
  lost_in_period: number;
  conversion_rate: number | null;
  urgent_overdue: number;
  urgent_due_soon: number;
  stages: CrmGroupStageMetric[];
  new_lead_objectives: CrmGroupObjectiveMetric[];
};

export type CrmGroupChannelMetric = {
  branch_scope: string;
  branch_name: string;
  channel: string;
  count: number;
};

export type CrmGroupLossReasonMetric = {
  branch_scope: string;
  branch_name: string;
  reason: string;
  count: number;
};

export type CrmGroupUrgentTask = {
  task_id: string;
  title: string;
  due_at: string;
  priority: string;
  branch_scope: string;
  branch_name: string;
  product_name: string;
  customer_name: string;
  responsible_name: string | null;
  overdue: boolean;
};

export type CrmGroupExecutiveData = {
  generated_at: string;
  period_start: string;
  period_end: string;
  sla: {
    timezone: string;
    hora_inicio: string;
    hora_fim: string;
    dias_uteis: number[];
    minutos_sla_especialista: number;
    cazu_24h: boolean;
  } | null;
  notifications: {
    pending_by_channel: Record<string, number>;
    whatsapp_delegated: number;
  };
  urgent_tasks: CrmGroupUrgentTask[];
  branches: CrmGroupBranchMetric[];
  channels: CrmGroupChannelMetric[];
  loss_reasons: CrmGroupLossReasonMetric[];
};

export type CrmGroupThreadsData = {
  threads: Array<{
    conversation_id: string;
    client_id: string;
    client_name: string;
    channel: string;
    provider: string;
    account_id: string;
    status: string;
    cazu_paused: boolean;
    paused_at: string | null;
    paused_by: string | null;
    started_at: string;
    last_at: string;
    branches: string[];
    messages: Array<{
      message_id: string;
      text: string;
      direction: string;
      kind: string;
      author_type: string;
      author_name: string;
      occurred_at: string;
      attachment_name: string | null;
      attachment_type: string | null;
      delivery_status: string;
    }>;
  }>;
  recent_interactions: Array<{
    interaction_id: string;
    client_name: string;
    channel: string;
    summary: string;
    direction: string | null;
    author_name: string;
    occurred_at: string;
  }>;
};
