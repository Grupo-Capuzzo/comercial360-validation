export type ExecutiveAmount = number | null;

export type CrmExecutiveStage = {
  code: string;
  name: string;
  type: string;
  order: number;
  count: number;
  value: ExecutiveAmount;
};

export type CrmExecutiveProduct = {
  code: string;
  name: string;
  total: number;
  open_count: number;
  won_count: number;
  lost_count: number;
  open_value: ExecutiveAmount;
  won_value: ExecutiveAmount;
  lost_value: ExecutiveAmount;
};

export type CrmExecutiveLeadProduct = {
  code: string;
  name: string;
  total: number;
  in_funnel: number;
  out_of_funnel: number;
  new_for_follow_up: number;
  not_converted_count: number;
  lost_count: number;
  objective_known: number;
  objective_home: number;
  objective_vehicle: number;
  credit_known: number;
  installment_known: number;
  simulation_requested: number;
  cazu_november: number;
};

export type CrmExecutiveLeadMetrics = {
  total: number;
  in_funnel: number;
  out_of_funnel: number;
  new_for_follow_up: number;
  not_converted_count: number;
  lost_count: number;
  objective_known: number;
  credit_known: number;
  installment_known: number;
  simulation_requested: number;
  cazu_november: number;
  products: CrmExecutiveLeadProduct[];
};

export type CrmExecutiveLossReason = {
  reason: string;
  count: number;
  value: ExecutiveAmount;
};

export type CrmExecutiveMonth = {
  month: string;
  created_count: number;
  created_value: ExecutiveAmount;
  won_count: number;
  won_value: ExecutiveAmount;
};

export type ServopaProductMetric = {
  name: string;
  segment: string;
  contracts: number;
  active: number;
  credit_sold: ExecutiveAmount;
  credit_active: ExecutiveAmount;
};

export type ServopaMonthMetric = {
  month: string;
  buyers: number;
  new_buyers: number;
  contracts: number;
  credit: ExecutiveAmount;
};

export type HealthPrimeMonthMetric = {
  month: string;
  contracts: number;
  clients: number;
  active_contracts: number;
  inactive_contracts: number;
  source_status_missing: number;
};

export type HealthPrimeExecutiveMetric = {
  available: boolean;
  reason?: string;
  source?: string;
  date_field?: string;
  latest_contract_date?: string | null;
  months: HealthPrimeMonthMetric[];
};

export type RegisteredContractsMonth = {
  month: string;
  contracts: number;
  clients: number;
  active_contracts: number;
  inactive_contracts: number;
  source_status_missing: number;
};

export type RegisteredContractsService = {
  product_id: string;
  code: string;
  name: string;
  category: string;
  company_code: string;
  company: string;
  contracts: number;
  clients: number;
  active_contracts: number;
  inactive_contracts: number;
  source_status_missing: number;
  latest_contract_date: string | null;
};

export type RegisteredContractsReport = {
  available: boolean;
  source: string;
  start_date: string;
  latest_contract_date: string | null;
  months: RegisteredContractsMonth[];
  services: RegisteredContractsService[];
};

export type AppPortfolioProductMetric = {
  code: string;
  name: string;
  category: "condominiums" | "actions" | "other";
  customer_summaries: number;
  customers: number;
  active_quotas: number | null;
  participation_percentage: number | null;
  participation_by_client: AppPortfolioParticipationClient[];
  principal_value: ExecutiveAmount;
  latest_reported_return: ExecutiveAmount;
  latest_reference: string | null;
  source_rows: number;
  pending_source_rows: number;
  active_source_rows: number;
  reserved_source_rows: number;
  closed_source_rows: number;
  included_in_validated_subtotal: boolean;
  requires_reconciliation: boolean;
  reconciliation_note: string | null;
};

export type AppPortfolioParticipationClient = {
  email: string;
  name: string;
  participation_percentage: number | null;
};

export type AppPortfolioMetric = {
  available: boolean;
  financial_values_available?: boolean;
  source?: string;
  customer_product_summaries?: number;
  validated_subtotal?: ExecutiveAmount;
  pending_source_rows?: number;
  collected_at?: string | null;
  complete?: boolean;
  coverage_note?: string;
  products?: AppPortfolioProductMetric[];
};

export type ServopaDelinquencyMetric = {
  contracts: number;
  clients: number;
  overdue_value: ExecutiveAmount;
  overdue_installments: number;
  history_contracts?: number;
  history_available: boolean;
  history_reason?: string;
};

export type ServopaExecutiveMetric = {
  available: boolean;
  reason?: string;
  total_records?: number;
  sold_count?: number;
  active_count?: number;
  cancelled_count?: number;
  reversed_count?: number;
  sold_credit?: ExecutiveAmount;
  active_credit?: ExecutiveAmount;
  avg_sold_ticket?: ExecutiveAmount;
  avg_active_ticket?: ExecutiveAmount;
  avg_active_installment?: ExecutiveAmount;
  contemplated_count?: number;
  alienated_count?: number;
  insured_count?: number;
  active_insured_count?: number;
  flex_count?: number;
  last_sale?: string | null;
  commission_available?: boolean;
  commission_reason?: string;
  offer_average_available?: boolean;
  offer_average_reason?: string;
  delinquency?: ServopaDelinquencyMetric;
  products?: ServopaProductMetric[];
  months?: ServopaMonthMetric[];
};

export type CrmExecutiveBranch = {
  scope: string;
  name: string;
  total: number;
  open_count: number;
  won_count: number;
  lost_count: number;
  proposal_count: number;
  open_value: ExecutiveAmount;
  won_value: ExecutiveAmount;
  lost_value: ExecutiveAmount;
  win_rate: number | null;
  stages: CrmExecutiveStage[];
  products: CrmExecutiveProduct[];
  lead_metrics: CrmExecutiveLeadMetrics;
  loss_reasons: CrmExecutiveLossReason[];
  months: CrmExecutiveMonth[];
  servopa: ServopaExecutiveMetric | null;
  health_prime?: HealthPrimeExecutiveMetric | null;
  app_portfolio?: AppPortfolioMetric | null;
};

export type CrmExecutiveDashboardData = {
  scope: string;
  can_view_values: boolean;
  is_admin: boolean;
  generated_at: string;
  branches: CrmExecutiveBranch[];
};

export type CrmNotificationSummary = {
  configuracao: {
    timezone: string;
    hora_inicio: string;
    hora_fim: string;
    minutos_sla_especialista: number;
    dias_uteis: number[];
    cazu_24h: boolean;
  };
  pendentes: Record<string, number>;
  whatsapp_delegado: number;
  atualizado_em: string;
};
