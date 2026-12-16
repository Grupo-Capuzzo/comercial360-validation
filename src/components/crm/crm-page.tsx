"use client";
import { useCrmPermissions, useCrmScope } from "@/components/crm/scope-context";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  completeCrmTask as completeCrmTaskScoped,
  createCrmNote as createCrmNoteScoped,
  createCrmTask as createCrmTaskScoped,
  CRM_LOSS_REASONS,
  deleteCrmTask as deleteCrmTaskScoped,
  deleteOpportunity as deleteOpportunityScoped,
  loadCrm as loadCrmScoped,
  moveOpportunity as moveOpportunityScoped,
  updateOpportunity as updateOpportunityScoped,
} from "@/services/crm.service";

import type {
  CrmOpportunityRow,
  CrmPipelineRow,
  CrmTaskRow,
} from "@/types/database";
import type { CrmLossReason } from "@/services/crm.service";

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatCurrency(value: number | null | undefined) {
  return currencyFormatter.format(value ?? 0);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "Não informado";

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Não informado";

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(date);
}

function formatDate(value: string | null | undefined) {
  if (!value) return "Não informado";

  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00`)
    : new Date(value);
  if (!Number.isFinite(date.getTime())) return "Não informado";

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(date);
}

function toDateTimeLocal(value: string | null | undefined) {
  if (!value) return "";

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";

  const pad = (number: number) =>
    String(number).padStart(2, "0");

  return `${date.getFullYear()}-${pad(
    date.getMonth() + 1,
  )}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

type TaskDueState = "atrasada" | "hoje" | "agendada" | "sem_prazo" | "concluida";
type TaskQueueFilter = "pendentes" | "atrasadas" | "hoje" | "sem_prazo" | "concluidas";
type PendingLoss = {
  opportunity: CrmOpportunityRow;
  stage: CrmPipelineRow;
  reason: CrmLossReason | "";
  observation: string;
  noteSaved?: boolean;
};

const lossReasonGuidance: Record<CrmLossReason, string> = {
  "Sem resposta": "O cliente parou de responder.",
  "Parcela ou valor": "O valor não coube para o cliente.",
  "Fechou com concorrente": "Contratou em outro lugar.",
  "Sem interesse": "Desistiu ou não quer o produto.",
  "Crédito não aprovado": "A análise foi recusada.",
  "Contato errado": "O número não é da pessoa.",
  Outro: "Nenhum dos motivos anteriores descreve o caso. Registre o contexto em uma nota.",
};

function isCompletedCrmTask(task: Pick<CrmTaskRow, "status">) {
  const normalized = task.status
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return ["concluida", "completed", "done"].includes(normalized);
}

function dateKeyInSaoPaulo(value: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Sao_Paulo",
    year: "numeric",
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")}`;
}

function getTaskDueState(task: CrmTaskRow, now: number): TaskDueState {
  if (isCompletedCrmTask(task)) return "concluida";
  if (!task.prazo_em) return "sem_prazo";

  const dueAt = new Date(task.prazo_em);
  if (!Number.isFinite(dueAt.getTime())) return "sem_prazo";
  if (dueAt.getTime() < now) return "atrasada";

  return dateKeyInSaoPaulo(dueAt) === dateKeyInSaoPaulo(new Date(now))
    ? "hoje"
    : "agendada";
}

export function CrmPage() {
  const scope = useCrmScope();
  const { can_write, can_delete } = useCrmPermissions();
  const moveOpportunity = (input: Parameters<typeof moveOpportunityScoped>[0]) => moveOpportunityScoped(input, scope);
  const createCrmNote = (input: Parameters<typeof createCrmNoteScoped>[0]) => createCrmNoteScoped(input, scope);
  const updateOpportunity = (input: Parameters<typeof updateOpportunityScoped>[0]) => updateOpportunityScoped(input, scope);
  const createCrmTask = (input: Parameters<typeof createCrmTaskScoped>[0]) => createCrmTaskScoped(input, scope);
  const completeCrmTask = (input: Parameters<typeof completeCrmTaskScoped>[0]) => completeCrmTaskScoped(input, scope);

  const [pipeline, setPipeline] = useState<CrmPipelineRow[]>([]);
  const [opportunities, setOpportunities] = useState<
    CrmOpportunityRow[]
  >([]);
  const [tasks, setTasks] = useState<CrmTaskRow[]>([]);
  const [queueNow, setQueueNow] = useState(() => Date.now());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [movingOpportunityId, setMovingOpportunityId] =
    useState<string | null>(null);

  const [savingOpportunityId, setSavingOpportunityId] =
    useState<string | null>(null);

  const [creatingTaskOpportunityId, setCreatingTaskOpportunityId] =
    useState<string | null>(null);

  const [completingTaskId, setCompletingTaskId] =
    useState<string | null>(null);

  const [deletingTaskId, setDeletingTaskId] =
    useState<string | null>(null);

  const [deletingOpportunityId, setDeletingOpportunityId] =
    useState<string | null>(null);
  const [lossDialog, setLossDialog] = useState<PendingLoss | null>(null);

  const [query, setQuery] = useState("");
  const [product, setProduct] = useState("todos");
  const [responsible, setResponsible] = useState("todos");
  const [pipelineView, setPipelineView] = useState<"quadro" | "lista">("quadro");
  const [workspaceView, setWorkspaceView] = useState<"pipeline" | "followups" | "tasks">("pipeline");
  const [expandedOpportunityId, setExpandedOpportunityId] = useState<string | null>(null);
  const [taskFormOnOpen, setTaskFormOnOpen] = useState(false);
  const boardScrollRef = useRef<HTMLDivElement>(null);
  const [taskFilter, setTaskFilter] = useState<TaskQueueFilter>("pendentes");
  const [taskQuery, setTaskQuery] = useState("");
  const [taskResponsible, setTaskResponsible] = useState("todos");
  const [taskVisibleLimit, setTaskVisibleLimit] = useState(20);
  const [showAllFollowUps, setShowAllFollowUps] = useState(false);

  const refresh = useCallback(async () => {
    const result = await loadCrmScoped(scope);

    if (!result.ok) {
      setError(
        `${result.error.source}: ${result.error.message}`,
      );

      return false;
    }

    setPipeline(result.data.pipeline);
    setOpportunities(result.data.opportunities);
    setTasks(result.data.tasks);

    return true;
  }, [scope]);

  useEffect(() => {
    const timer = window.setInterval(() => setQueueNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;

    async function initialize() {
      setLoading(true);
      setError(null);
      try {
        const result = await loadCrmScoped(scope);
        if (!active) return;

        if (!result.ok) {
          setError(`${result.error.source}: ${result.error.message}`);
          setPipeline([]);
          setOpportunities([]);
          setTasks([]);
        } else {
          setPipeline(result.data.pipeline);
          setOpportunities(result.data.opportunities);
          setTasks(result.data.tasks);
        }
      } catch (err) {
        if (!active) return;
        console.error("Falha ao carregar Pipeline e tarefas", err);
        setError("Não foi possível carregar oportunidades e tarefas. Tente novamente.");
        setPipeline([]);
        setOpportunities([]);
        setTasks([]);
      } finally {
        if (active) setLoading(false);
      }
    }

    void initialize();

    return () => {
      active = false;
    };
  }, [scope]);

  const products = useMemo(
    () =>
      Array.from(
        new Map(
          opportunities
            .filter(
              (item) =>
                item.produto_codigo &&
                item.produto_nome,
            )
            .map((item) => [
              item.produto_codigo as string,
              item.produto_nome as string,
            ]),
        ),
      ).sort((a, b) =>
        a[1].localeCompare(b[1], "pt-BR"),
      ),
    [opportunities],
  );

  const responsibles = useMemo(
    () =>
      Array.from(
        new Set(
          opportunities
            .map((item) => item.responsavel_nome)
            .filter(
              (value): value is string =>
                Boolean(value),
            ),
        ),
      ).sort((a, b) =>
        a.localeCompare(b, "pt-BR"),
      ),
    [opportunities],
  );

  const filteredOpportunities = useMemo(() => {
    const search = query.trim().toLowerCase();

    return opportunities.filter((item) => {
      const name =
        item.nome_cliente ||
        item.nome_prospect ||
        "";

      const matchesSearch =
        !search ||
        name.toLowerCase().includes(search) ||
        item.titulo.toLowerCase().includes(search) ||
        item.produto_nome
          ?.toLowerCase()
          .includes(search) ||
        item.responsavel_nome
          ?.toLowerCase()
          .includes(search);

      const matchesProduct =
        product === "todos" ||
        item.produto_codigo === product;

      const matchesResponsible =
        responsible === "todos" ||
        item.responsavel_nome === responsible;

      return (
        matchesSearch &&
        matchesProduct &&
        matchesResponsible
      );
    });
  }, [
    opportunities,
    query,
    product,
    responsible,
  ]);

  const totalPotential = useMemo(
    () =>
      opportunities.reduce(
        (total, item) =>
          total +
          Number(item.valor_potencial ?? 0),
        0,
      ),
    [opportunities],
  );

  const weightedPotential = useMemo(
    () =>
      opportunities.reduce(
        (total, item) => {
          const value = Number(
            item.valor_potencial ?? 0,
          );

          const probability = Number(
            item.probabilidade ?? 0,
          );

          return total + value * (probability / 100);
        },
        0,
      ),
    [opportunities],
  );

  const openOpportunities = useMemo(
    () =>
      opportunities.filter(
        (item) =>
          item.etapa_tipo === "aberta",
      ).length,
    [opportunities],
  );

  const pendingTasks = useMemo(
    () =>
      tasks.filter(
        (item) => !isCompletedCrmTask(item),
      ).length,
    [tasks],
  );

  const taskQueueCounts = useMemo(() => {
    const counts = { pendentes: 0, atrasadas: 0, hoje: 0, sem_prazo: 0, concluidas: 0 };

    for (const task of tasks) {
      const state = getTaskDueState(task, queueNow);
      if (state === "concluida") counts.concluidas += 1;
      else {
        counts.pendentes += 1;
        if (state === "atrasada") counts.atrasadas += 1;
        if (state === "hoje") counts.hoje += 1;
        if (state === "sem_prazo") counts.sem_prazo += 1;
      }
    }

    return counts;
  }, [tasks, queueNow]);

  const taskResponsibleOptions = useMemo(
    () => Array.from(new Set(tasks.map((task) => task.responsavel_nome).filter((value): value is string => Boolean(value))))
      .sort((a, b) => a.localeCompare(b, "pt-BR")),
    [tasks],
  );

  const visibleTasks = useMemo(() => {
    const search = taskQuery.trim().toLocaleLowerCase("pt-BR");

    return tasks.filter((task) => {
      const dueState = getTaskDueState(task, queueNow);
      const matchesFilter =
        taskFilter === "pendentes" ? dueState !== "concluida" :
        taskFilter === "concluidas" ? dueState === "concluida" :
        taskFilter === "atrasadas" ? dueState === "atrasada" :
        taskFilter === "hoje" ? dueState === "hoje" :
        dueState === "sem_prazo";
      const haystack = [task.titulo, task.descricao, task.nome_cliente, task.responsavel_nome]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("pt-BR");

      return matchesFilter && (!search || haystack.includes(search)) &&
        (taskResponsible === "todos" || task.responsavel_nome === taskResponsible);
    });
  }, [tasks, taskFilter, taskQuery, taskResponsible, queueNow]);

  const opportunitiesWithoutPendingTask = useMemo(() => {
    const opportunitiesWithTask = new Set(
      tasks
        .filter((task) => !isCompletedCrmTask(task) && task.oportunidade_id)
        .map((task) => task.oportunidade_id as string),
    );

    return filteredOpportunities
      .filter((opportunity) => opportunity.etapa_tipo === "aberta" && !opportunitiesWithTask.has(opportunity.oportunidade_id))
      .sort((a, b) => {
        const aDue = a.proxima_acao_em ? Date.parse(a.proxima_acao_em) : Number.NaN;
        const bDue = b.proxima_acao_em ? Date.parse(b.proxima_acao_em) : Number.NaN;
        const aGroup = !Number.isFinite(aDue) ? 0 : aDue <= queueNow ? 1 : 2;
        const bGroup = !Number.isFinite(bDue) ? 0 : bDue <= queueNow ? 1 : 2;

        if (aGroup !== bGroup) return aGroup - bGroup;
        if (aGroup === 1 && aDue !== bDue) return aDue - bDue;
        return b.atualizado_em.localeCompare(a.atualizado_em);
      });
  }, [filteredOpportunities, tasks, queueNow]);

  const followUpItemsToShow = showAllFollowUps
    ? opportunitiesWithoutPendingTask
    : opportunitiesWithoutPendingTask.slice(0, 6);
  const selectedOpportunity = opportunities.find((item) => item.oportunidade_id === expandedOpportunityId) ?? null;

  async function handleMoveOpportunity(
    opportunity: CrmOpportunityRow,
    newStageCode: string,
  ): Promise<string | null> {
    if (
      movingOpportunityId ||
      newStageCode === opportunity.etapa_codigo
    ) {
      return null;
    }

    const newStage = pipeline.find(
      (stage) =>
        stage.codigo === newStageCode,
    );

    if (!newStage) {
      const errorMessage = "Etapa de destino não encontrada.";
      setError(errorMessage);
      return errorMessage;
    }

    if (newStage.tipo === "perdida") {
      setError(null);
      setLossDialog({ opportunity, stage: newStage, reason: "", observation: "" });
      return null;
    }

    return persistOpportunityMove(opportunity, newStage);
  }

  async function confirmLoss() {
    if (!lossDialog || movingOpportunityId) return;
    if (!lossDialog.reason) {
      setError("Selecione o motivo da perda.");
      return;
    }
    if (lossDialog.reason === "Outro" && !lossDialog.observation.trim()) {
      setError("Descreva o motivo em uma nota para selecionar ‘Outro’.");
      return;
    }

    const result = await persistOpportunityMove(
      lossDialog.opportunity,
      lossDialog.stage,
      lossDialog.reason,
      lossDialog.observation.trim(),
      Boolean(lossDialog.noteSaved),
    );
    if (!result) setLossDialog(null);
  }

  async function persistOpportunityMove(
    opportunity: CrmOpportunityRow,
    newStage: CrmPipelineRow,
    lossReason?: CrmLossReason,
    lossObservation?: string,
    noteAlreadySaved = false,
  ): Promise<string | null> {
    const previousOpportunities = opportunities;

    setMovingOpportunityId(opportunity.oportunidade_id);
    setError(null);
    setMessage(null);

    let noteSaved = noteAlreadySaved;

    try {
      if (lossReason === "Outro" && lossObservation && !noteAlreadySaved) {
        const note = await createCrmNote({
          oportunidadeId: opportunity.oportunidade_id,
          conteudo: `Observação de encerramento (motivo Outro):\n${lossObservation}`,
        });
        if (!note.ok) {
          const errorMessage = note.error || "Não foi possível salvar a observação como nota.";
          setError(errorMessage);
          return errorMessage;
        }
        noteSaved = true;
        setLossDialog((current) => current?.opportunity.oportunidade_id === opportunity.oportunidade_id
          ? { ...current, noteSaved: true }
          : current);
      }

      setOpportunities((current) =>
        current.map((item) =>
          item.oportunidade_id === opportunity.oportunidade_id
            ? {
                ...item,
                etapa_id: newStage.etapa_id,
                etapa_codigo: newStage.codigo,
                etapa_nome: newStage.nome,
                etapa_ordem: newStage.ordem,
                etapa_tipo: newStage.tipo,
                probabilidade: newStage.probabilidade_padrao ?? 0,
                motivo_perda: newStage.tipo === "perdida" ? lossReason ?? null : null,
              }
            : item,
        ),
      );

      const result =
        await moveOpportunity({
          oportunidadeId:
            opportunity.oportunidade_id,
          etapaCodigo:
            newStage.codigo,
          motivoPerda:
            lossReason,
        });

      if (!result.ok) {
        setOpportunities(previousOpportunities);
        const errorMessage = `${result.error || "Não foi possível movimentar a oportunidade."}${noteSaved ? " A observação já foi salva como nota." : ""}`;
        setError(errorMessage);
        return errorMessage;
      }

      setMessage(
        `"${opportunity.titulo}" movida para ${newStage.nome}.`,
      );

      await refresh();
      return null;
    } catch (err) {
      setOpportunities(previousOpportunities);
      const errorMessage = `${err instanceof Error
        ? err.message
        : "Erro inesperado ao movimentar a oportunidade."}${noteSaved ? " A observação já foi salva como nota." : ""}`;
      setError(errorMessage);
      return errorMessage;
    } finally {
      setMovingOpportunityId(null);
    }
  }

  async function handleUpdateOpportunity(
    opportunity: CrmOpportunityRow,
    form: FormData,
  ): Promise<string | null> {
    setSavingOpportunityId(
      opportunity.oportunidade_id,
    );

    setError(null);
    setMessage(null);

    try {
      const action = String(
        form.get("proxima_acao") ?? "",
      );

      const actionAt = String(
        form.get("proxima_acao_em") ?? "",
      );

      const closingDate = String(
        form.get("previsao_fechamento") ?? "",
      );

      const result =
        await updateOpportunity({
          oportunidadeId:
            opportunity.oportunidade_id,

          proximaAcao: action,

          proximaAcaoEm: actionAt
            ? new Date(
                actionAt,
              ).toISOString()
            : "",

          previsaoFechamento:
            closingDate,
        });

      if (!result.ok) {
        const errorMessage = result.error || "Não foi possível atualizar a oportunidade.";
        setError(errorMessage);
        return errorMessage;
      }

      setMessage(
        `Operação de "${opportunity.titulo}" atualizada.`,
      );

      await refresh();
      return null;
    } catch (err) {
      const errorMessage = err instanceof Error
        ? err.message
        : "Erro inesperado ao atualizar a oportunidade.";
      setError(errorMessage);
      return errorMessage;
    } finally {
      setSavingOpportunityId(null);
    }
  }

  async function handleCreateTask(
    opportunity: CrmOpportunityRow,
    event: FormEvent<HTMLFormElement>,
  ): Promise<string | null> {
    event.preventDefault();

    const formElement =
      event.currentTarget;

    const form =
      new FormData(formElement);

    const title = String(
      form.get("titulo") ?? "",
    ).trim();

    if (!title) {
      const errorMessage = "O título da tarefa é obrigatório.";
      setError(errorMessage);
      return errorMessage;
    }

    setCreatingTaskOpportunityId(
      opportunity.oportunidade_id,
    );

    setError(null);
    setMessage(null);

    try {
      const deadline = String(
        form.get("prazo_em") ?? "",
      );

      const result =
        await createCrmTask({
          oportunidadeId:
            opportunity.oportunidade_id,

          titulo: title,

          descricao: String(
            form.get("descricao") ?? "",
          ),

          tipo: String(
            form.get("tipo") ??
              "follow_up",
          ),

          prioridade: String(
            form.get("prioridade") ??
              "normal",
          ),

          responsavelUsuarioId:
            opportunity.responsavel_usuario_id ?? undefined,

          prazoEm: deadline
            ? new Date(
                deadline,
              ).toISOString()
            : undefined,
        });

      if (!result.ok) {
        const errorMessage = result.error || "Não foi possível criar a tarefa.";
        setError(errorMessage);
        return errorMessage;
      }

      formElement.reset();

      setMessage(
        `Tarefa criada para "${opportunity.titulo}".`,
      );

      await refresh();
      return null;
    } catch (err) {
      const errorMessage = err instanceof Error
        ? err.message
        : "Erro inesperado ao criar a tarefa.";
      setError(errorMessage);
      return errorMessage;
    } finally {
      setCreatingTaskOpportunityId(
        null,
      );
    }
  }

  async function handleCompleteTask(
    task: CrmTaskRow,
  ) {
    if (completingTaskId || isCompletedCrmTask(task)) {
      return;
    }

    setCompletingTaskId(
      task.tarefa_id,
    );

    setError(null);
    setMessage(null);

    try {
      const result =
        await completeCrmTask(
          task.tarefa_id,
        );

      if (!result.ok) {
        setError(
          result.error ||
            "Não foi possível concluir a tarefa.",
        );

        return;
      }

      setMessage(
        `Tarefa "${task.titulo}" concluída.`,
      );

      await refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao concluir a tarefa.",
      );
    } finally {
      setCompletingTaskId(null);
    }
  }

  async function handleDeleteTask(task: CrmTaskRow) {
    const completed = isCompletedCrmTask(task);
    if (!can_delete || completed || deletingTaskId) return;
    if (!window.confirm(`Excluir a tarefa "${task.titulo}"? Esta ação não pode ser desfeita.`)) return;

    setDeletingTaskId(task.tarefa_id);
    setError(null);
    setMessage(null);
    try {
      const result = await deleteCrmTaskScoped(task.tarefa_id, scope);
      if (!result.ok) {
        setError(result.error === "crm_record_has_history"
          ? "Esta tarefa já faz parte do histórico e não pode ser excluída."
          : result.error || "Não foi possível excluir a tarefa.");
        return;
      }
      setMessage(`Tarefa "${task.titulo}" excluída.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível excluir a tarefa.");
    } finally {
      setDeletingTaskId(null);
    }
  }

  async function handleDeleteOpportunity(opportunity: CrmOpportunityRow) {
    if (!can_delete || opportunity.classificacao === "pendente" || deletingOpportunityId) return;
    if (!window.confirm(`Excluir a oportunidade "${opportunity.titulo}"? Só é possível excluir registros sem histórico vinculado.`)) return;

    setDeletingOpportunityId(opportunity.oportunidade_id);
    setError(null);
    setMessage(null);
    try {
      const result = await deleteOpportunityScoped(opportunity.oportunidade_id, scope);
      if (!result.ok) {
        setError(result.error === "crm_record_has_history"
          ? "Esta oportunidade tem tarefas, notas, interações ou conversões vinculadas e foi preservada."
          : result.error || "Não foi possível excluir a oportunidade.");
        return;
      }
      setMessage(`Oportunidade "${opportunity.titulo}" excluída.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível excluir a oportunidade.");
    } finally {
      setDeletingOpportunityId(null);
    }
  }

  return (
    <div className="space-y-6">
      {opportunities.some(row => row.classificacao === "pendente") && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">Há negócios pendentes de classificação. Eles permanecem no histórico do CRM Geral e não podem ser operados até a validação da empresa.</p>}
      <section className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--gold-dark)]">Vendas do grupo</p>
          <h2 className="mt-1 text-xl font-semibold text-[var(--navy)]">Pipeline comercial</h2>
        </div>
        <p className="text-xs text-slate-500">Acompanhe etapas, próximos contatos e tarefas em áreas separadas.</p>
      </section>

      {message ? (
        <section className="flex items-center justify-between gap-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4">
          <p className="text-sm font-medium text-emerald-800">
            {message}
          </p>

          <button
            className="text-xs font-semibold text-emerald-700"
            onClick={() =>
              setMessage(null)
            }
            type="button"
          >
            Fechar
          </button>
        </section>
      ) : null}

      {error ? (
        <section className="flex items-center justify-between gap-4 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4">
          <p className="text-sm font-medium text-rose-700">
            {error}
          </p>

          <button
            className="text-xs font-semibold text-rose-700"
            onClick={() =>
              setError(null)
            }
            type="button"
          >
            Fechar
          </button>
        </section>
      ) : null}

      <section className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        <Metric
          label="Oportunidades abertas"
          value={openOpportunities.toLocaleString(
            "pt-BR",
          )}
        />

        <Metric
          label="Potencial comercial"
          value={formatCurrency(
            totalPotential,
          )}
        />

        <Metric
          label="Potencial ponderado"
          value={formatCurrency(
            weightedPotential,
          )}
        />

        <Metric
          label="Tarefas pendentes"
          value={pendingTasks.toLocaleString(
            "pt-BR",
          )}
        />
      </section>

      <nav aria-label="Visões de vendas" className="flex max-w-full gap-2 overflow-x-auto border-b border-slate-200 pb-2">
        {([
          ["pipeline", "Pipeline", openOpportunities],
          ["followups", "Sem follow-up", opportunitiesWithoutPendingTask.length],
          ["tasks", "Tarefas", pendingTasks],
        ] as const).map(([view, label, count]) => (
          <button
            aria-pressed={workspaceView === view}
            className={`shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition ${workspaceView === view ? "bg-[var(--navy)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}
            key={view}
            onClick={() => {
              setWorkspaceView(view);
              setExpandedOpportunityId(null);
              setTaskFormOnOpen(false);
            }}
            type="button"
          >
            {label}<span className={`ml-2 rounded-full px-2 py-0.5 text-xs ${workspaceView === view ? "bg-white/15" : "bg-slate-100"}`}>{count}</span>
          </button>
        ))}
      </nav>

      {workspaceView !== "tasks" ? <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_220px_240px_auto]">
          <input
            className="input"
            onChange={(event) =>
              setQuery(
                event.target.value,
              )
            }
            placeholder="Buscar oportunidade, cliente ou responsável..."
            type="search"
            value={query}
          />

          <select
            className="input"
            onChange={(event) =>
              setProduct(
                event.target.value,
              )
            }
            value={product}
          >
            <option value="todos">
              Todos os produtos
            </option>

            {products.map(
              ([code, name]) => (
                <option
                  key={code}
                  value={code}
                >
                  {name}
                </option>
              ),
            )}
          </select>

          <select
            className="input"
            onChange={(event) =>
              setResponsible(
                event.target.value,
              )
            }
            value={responsible}
          >
            <option value="todos">
              Todos os responsáveis
            </option>

            {responsibles.map(
              (item) => (
                <option
                  key={item}
                  value={item}
                >
                  {item}
                </option>
              ),
            )}
          </select>

          {workspaceView === "pipeline" ? <div className="flex h-11 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1" role="group" aria-label="Modo de visualização das oportunidades">
            <button
              aria-pressed={pipelineView === "quadro"}
              className={`h-full flex-1 rounded-lg px-3 text-xs font-semibold transition ${pipelineView === "quadro" ? "bg-white text-[var(--navy)] shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
              onClick={() => setPipelineView("quadro")}
              type="button"
            >
              Quadro
            </button>
            <button
              aria-pressed={pipelineView === "lista"}
              className={`h-full flex-1 rounded-lg px-3 text-xs font-semibold transition ${pipelineView === "lista" ? "bg-white text-[var(--navy)] shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
              onClick={() => setPipelineView("lista")}
              type="button"
            >
              Lista
            </button>
          </div> : null}
        </div>
      </section> : null}

      {workspaceView === "followups" && !loading ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-amber-800">
                Acompanhamento comercial
              </p>
              <h2 className="mt-1 text-lg font-semibold text-[var(--navy)]">
                Oportunidades sem tarefa de follow-up
              </h2>
              <p className="mt-1 max-w-3xl text-sm text-slate-600">
                Leads sem tarefa ativa aguardam a definição do próximo contato combinado.
              </p>
            </div>
            <span className="rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-amber-900 ring-1 ring-amber-200">
              {opportunitiesWithoutPendingTask.length.toLocaleString("pt-BR")} para organizar
            </span>
          </div>

          {followUpItemsToShow.length === 0 ? (
            <p className="mt-4 rounded-xl bg-white/80 p-4 text-sm text-slate-600">
              Nenhuma oportunidade aberta sem tarefa neste filtro.
            </p>
          ) : (
            <div className="mt-4 grid gap-3 xl:grid-cols-2">
              {followUpItemsToShow.map((opportunity) => (
                <FollowUpQueueItem
                  canWrite={can_write && opportunity.classificacao !== "pendente"}
                  key={opportunity.oportunidade_id}
                  now={queueNow}
                  onOpen={(selected) => {
                    setTaskFormOnOpen(true);
                    setExpandedOpportunityId(selected.oportunidade_id);
                  }}
                  opportunity={opportunity}
                />
              ))}
            </div>
          )}

          {opportunitiesWithoutPendingTask.length > 6 ? (
            <button
              className="mt-4 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              onClick={() => setShowAllFollowUps((value) => !value)}
              type="button"
            >
              {showAllFollowUps ? "Mostrar menos" : `Ver todas (${opportunitiesWithoutPendingTask.length})`}
            </button>
          ) : null}
        </section>
      ) : null}

      {workspaceView === "pipeline" && (loading ? (
        <section aria-busy="true" aria-live="polite" className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-5 text-[var(--brand-text)] sm:p-7" role="status">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-[var(--brand-accent)] border-r-transparent" />
            <div>
              <p className="text-sm font-semibold">Carregando oportunidades e tarefas…</p>
              <p className="mt-1 text-xs text-[var(--crm-muted)]">Preparando etapas, prazos e próximos contatos.</p>
            </div>
          </div>
          <div aria-hidden="true" className="mt-6 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((item) => (
              <div className="rounded-xl border border-[var(--crm-border)] p-4" key={item}>
                <span className="block h-3 w-2/5 animate-pulse rounded bg-[var(--crm-border)]" />
                <span className="mt-4 block h-3 w-4/5 animate-pulse rounded bg-[var(--crm-border)]" />
                <span className="mt-2 block h-3 w-3/5 animate-pulse rounded bg-[var(--crm-border)]" />
                <span className="mt-6 block h-12 animate-pulse rounded-lg bg-[var(--crm-border)]" />
              </div>
            ))}
          </div>
        </section>
      ) : pipelineView === "lista" ? (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">Oportunidades</h2>
              <p className="mt-0.5 text-xs text-slate-500">Ajuste a etapa pela lista e abra uma linha para editar ou agendar o próximo contato.</p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
              {filteredOpportunities.length.toLocaleString("pt-BR")} registros
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left text-sm">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Oportunidade</th>
                  <th className="px-4 py-3 font-semibold">Etapa</th>
                  <th className="px-4 py-3 font-semibold">Valor</th>
                  <th className="px-4 py-3 font-semibold">Próxima ação</th>
                  <th className="px-4 py-3 font-semibold">Responsável</th>
                  <th className="px-4 py-3 text-right font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOpportunities.length === 0 ? (
                  <tr>
                    <td className="px-4 py-10 text-center text-sm text-slate-500" colSpan={6}>
                      Nenhuma oportunidade encontrada com estes filtros.
                    </td>
                  </tr>
                ) : filteredOpportunities.map((opportunity) => {
                  const displayName = opportunity.nome_cliente || opportunity.nome_prospect || "Prospect sem nome";
                  const dueAt = opportunity.proxima_acao_em ? Date.parse(opportunity.proxima_acao_em) : Number.NaN;
                  const isOverdue = Number.isFinite(dueAt) && dueAt < queueNow;
                  const canWriteOpportunity = can_write && opportunity.classificacao !== "pendente";
                  const isDisabled = Boolean(movingOpportunityId || savingOpportunityId || creatingTaskOpportunityId);

                  return (
                    <tr className="align-top hover:bg-slate-50/70" key={opportunity.oportunidade_id}>
                        <td className="min-w-[230px] px-4 py-3">
                          <p className="font-semibold text-slate-800">{opportunity.titulo}</p>
                          <p className="mt-1 text-xs text-slate-500">{displayName}</p>
                          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--gold-dark)]">{opportunity.produto_nome || "Produto não informado"}</p>
                        </td>
                        <td className="min-w-[170px] px-4 py-3">
                          <select
                            aria-label={`Etapa da oportunidade ${opportunity.titulo}`}
                            className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 outline-none focus:border-[var(--gold)] disabled:opacity-50"
                            disabled={isDisabled || !canWriteOpportunity}
                            id={`opportunity-stage-${opportunity.oportunidade_id}`}
                            onChange={(event) => void handleMoveOpportunity(opportunity, event.target.value)}
                            value={opportunity.etapa_codigo}
                          >
                            {pipeline.map((stage) => <option key={stage.etapa_id} value={stage.codigo}>{stage.nome}</option>)}
                          </select>
                          {movingOpportunityId === opportunity.oportunidade_id ? <p className="mt-1 text-[10px] text-[var(--gold-dark)]">Atualizando etapa…</p> : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <p className="font-semibold text-[var(--navy)]">{formatCurrency(opportunity.valor_potencial)}</p>
                          <p className="mt-1 text-xs text-slate-500">{opportunity.probabilidade ?? 0}% de probabilidade</p>
                        </td>
                        <td className="max-w-[300px] px-4 py-3">
                          {opportunity.proxima_acao ? (
                            <>
                              <p className="line-clamp-2 text-xs leading-5 text-slate-700">{opportunity.proxima_acao}</p>
                              <p className={`mt-1 text-[10px] ${isOverdue ? "font-semibold text-rose-700" : "text-slate-500"}`}>
                                {opportunity.proxima_acao_em ? `${isOverdue ? "Atrasada · " : "Prazo · "}${formatDateTime(opportunity.proxima_acao_em)}` : "Sem prazo definido"}
                              </p>
                            </>
                          ) : <span className="text-xs font-medium text-amber-800">Definir próximo contato</span>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{opportunity.responsavel_nome || "Sem responsável"}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <button
                            aria-expanded={expandedOpportunityId === opportunity.oportunidade_id}
                            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-white"
                            onClick={() => {
                              setTaskFormOnOpen(false);
                              setExpandedOpportunityId(opportunity.oportunidade_id);
                            }}
                            type="button"
                          >
                            Abrir
                          </button>
                        </td>
                      </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">Etapas do funil <span className="mx-1 text-slate-300">·</span> percorra na horizontal sem reduzir a página.</p>
            <div className="flex gap-1.5">
              <button aria-label="Ver etapas anteriores" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50" onClick={() => boardScrollRef.current?.scrollBy({ left: -720, behavior: "smooth" })} type="button">←</button>
              <button aria-label="Ver próximas etapas" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50" onClick={() => boardScrollRef.current?.scrollBy({ left: 720, behavior: "smooth" })} type="button">→</button>
            </div>
          </div>
          <div aria-label="Etapas do funil de vendas" className="crm-board-scroll max-w-full overflow-x-auto pb-3" ref={boardScrollRef} role="region" tabIndex={0}>
          <div className="flex w-max items-start gap-3">
            {pipeline.map(
              (stage) => {
                const stageOpportunities =
                  filteredOpportunities.filter(
                    (item) =>
                      item.etapa_codigo ===
                      stage.codigo,
                  );

                const stageValue =
                  stageOpportunities.reduce(
                    (total, item) =>
                      total +
                      Number(
                        item.valor_potencial ??
                          0,
                      ),
                    0,
                  );

                return (
                  <div
                    className="w-[320px] max-w-[calc(100vw-2rem)] shrink-0 rounded-2xl border border-slate-200 bg-slate-100/60 p-3"
                    key={
                      stage.etapa_id
                    }
                  >
                    <div className="mb-3 rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200/70">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 className="text-sm font-semibold text-[var(--navy)]">
                            {
                              stage.nome
                            }
                          </h2>

                        </div>

                        <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">
                          {
                            stageOpportunities.length
                          }
                        </span>
                      </div>

                      <p className="mt-2 text-xs font-semibold text-slate-600">
                        {formatCurrency(
                          stageValue,
                        )}
                      </p>
                    </div>

                    <div className="space-y-3">
                      {stageOpportunities.length ===
                      0 ? (
                        <div className="rounded-xl border border-dashed border-slate-300 bg-white/60 p-4 text-center text-xs text-slate-400">
                          Nenhuma oportunidade
                        </div>
                      ) : (
                        stageOpportunities.map(
                          (
                            opportunity,
                          ) => (
                            <OpportunityCard
                              canDelete={can_delete && opportunity.classificacao !== "pendente"}
                              canWrite={can_write && opportunity.classificacao !== "pendente"}
                              creatingTask={
                                creatingTaskOpportunityId ===
                                opportunity.oportunidade_id
                              }
                              disabled={Boolean(
                                movingOpportunityId ||
                                  savingOpportunityId ||
                                  creatingTaskOpportunityId,
                              )}
                              deleting={deletingOpportunityId === opportunity.oportunidade_id}
                              key={
                                opportunity.oportunidade_id
                              }
                              moving={
                                movingOpportunityId ===
                                opportunity.oportunidade_id
                              }
                              onCreateTask={
                                handleCreateTask
                              }
                              onDelete={handleDeleteOpportunity}
                              onMove={
                                handleMoveOpportunity
                              }
                              onUpdate={
                                handleUpdateOpportunity
                              }
                              onToggleExpanded={() => {
                                setTaskFormOnOpen(false);
                                setExpandedOpportunityId(opportunity.oportunidade_id);
                              }}
                              opportunity={
                                opportunity
                              }
                              pipeline={
                                pipeline
                              }
                              saving={
                                savingOpportunityId ===
                                opportunity.oportunidade_id
                              }
                            />
                          ),
                        )
                      )}
                    </div>
                  </div>
                );
              },
            )}
          </div>
          </div>
        </section>
      ))}

      {selectedOpportunity ? (
        <div className="fixed inset-0 z-[70]">
          <button aria-label="Fechar detalhes da oportunidade" className="absolute inset-0 bg-slate-950/35" onClick={() => { setExpandedOpportunityId(null); setTaskFormOnOpen(false); }} type="button" />
          <aside aria-labelledby="crm-opportunity-drawer-title" aria-modal="true" className="absolute inset-y-0 right-0 flex w-full max-w-xl flex-col overflow-hidden border-l border-slate-200 bg-[var(--surface-muted)] shadow-2xl" role="dialog">
            <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--gold-dark)]">Oportunidade</p>
                <h2 className="mt-1 truncate text-base font-semibold text-[var(--navy)]" id="crm-opportunity-drawer-title">{selectedOpportunity.titulo}</h2>
              </div>
              <button aria-label="Fechar" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-lg text-slate-600 hover:bg-slate-50" onClick={() => { setExpandedOpportunityId(null); setTaskFormOnOpen(false); }} type="button">×</button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
              <OpportunityCard
                canDelete={can_delete && selectedOpportunity.classificacao !== "pendente"}
                canWrite={can_write && selectedOpportunity.classificacao !== "pendente"}
                creatingTask={creatingTaskOpportunityId === selectedOpportunity.oportunidade_id}
                disabled={Boolean(movingOpportunityId || savingOpportunityId || creatingTaskOpportunityId)}
                deleting={deletingOpportunityId === selectedOpportunity.oportunidade_id}
                moving={movingOpportunityId === selectedOpportunity.oportunidade_id}
                onCreateTask={handleCreateTask}
                onDelete={handleDeleteOpportunity}
                onMove={handleMoveOpportunity}
                onUpdate={handleUpdateOpportunity}
                opportunity={selectedOpportunity}
                pipeline={pipeline}
                saving={savingOpportunityId === selectedOpportunity.oportunidade_id}
                expanded
                initialTaskForm={taskFormOnOpen}
                key={selectedOpportunity.oportunidade_id}
                onToggleExpanded={() => { setExpandedOpportunityId(null); setTaskFormOnOpen(false); }}
              />
            </div>
          </aside>
        </div>
      ) : null}

      {workspaceView === "tasks" ? (<section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="font-serif text-xl font-semibold text-[var(--navy)]">
            Fila de tarefas
          </h2>

          <p className="mt-1 text-sm text-slate-500">
            Prazos e status dos follow-ups vinculados às oportunidades.
          </p>

          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <input
              className="input"
              onChange={(event) => setTaskQuery(event.target.value)}
              placeholder="Buscar tarefa, contato ou responsável..."
              type="search"
              value={taskQuery}
            />
            <select
              className="input"
              onChange={(event) => setTaskResponsible(event.target.value)}
              value={taskResponsible}
            >
              <option value="todos">Todos os responsáveis</option>
              {taskResponsibleOptions.map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </select>
          </div>

          <div aria-label="Filtrar tarefas por prazo e status" className="mt-3 flex flex-wrap gap-2" role="group">
            {([
              ["pendentes", "Pendentes", taskQueueCounts.pendentes],
              ["atrasadas", "Atrasadas", taskQueueCounts.atrasadas],
              ["hoje", "Hoje", taskQueueCounts.hoje],
              ["sem_prazo", "Sem prazo", taskQueueCounts.sem_prazo],
              ["concluidas", "Concluídas", taskQueueCounts.concluidas],
            ] as const).map(([key, label, count]) => (
              <button
                aria-pressed={taskFilter === key}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${taskFilter === key ? "bg-[var(--navy)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}
                key={key}
                onClick={() => {
                  setTaskFilter(key);
                  setTaskVisibleLimit(20);
                }}
                type="button"
              >
                {label} ({count})
              </button>
            ))}
          </div>
        </div>

        {visibleTasks.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {tasks.length === 0
              ? "Nenhuma tarefa registrada."
              : "Nenhuma tarefa corresponde a este filtro."}
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100">
            {visibleTasks
              .slice(0, taskVisibleLimit)
              .map((task) => {
                const completed = isCompletedCrmTask(task);
                const dueState = getTaskDueState(task, queueNow);
                const dueStateLabel = {
                  atrasada: "Atrasada",
                  hoje: "Para hoje",
                  agendada: "Agendada",
                  sem_prazo: "Sem prazo",
                  concluida: "Concluída",
                }[dueState];
                const dueStateStyle = {
                  atrasada: "bg-rose-50 text-rose-700",
                  hoje: "bg-amber-50 text-amber-800",
                  agendada: "bg-blue-50 text-blue-700",
                  sem_prazo: "bg-slate-100 text-slate-600",
                  concluida: "bg-emerald-50 text-emerald-700",
                }[dueState];

                return (
                  <div
                    className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                    key={
                      task.tarefa_id
                    }
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p
                          className={`text-sm font-semibold ${
                            completed
                              ? "text-slate-400 line-through"
                              : "text-slate-800"
                          }`}
                        >
                          {
                            task.titulo
                          }
                        </p>

                        <PriorityBadge
                          priority={
                            task.prioridade
                          }
                        />
                      </div>

                      <p className="mt-1 text-xs text-slate-400">
                        {task.nome_cliente ||
                          "Oportunidade / prospect"}{" "}
                        ·{" "}
                        {task.responsavel_nome ||
                          "Usuário autenticado"}
                      </p>

                      {task.descricao ? (
                        <p className="mt-2 max-w-2xl text-xs leading-5 text-slate-500">
                          {
                            task.descricao
                          }
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-col gap-2 sm:items-end">
                      <span className={`inline-flex w-fit rounded-full px-2.5 py-1 text-[11px] font-semibold ${dueStateStyle}`}>
                        {dueStateLabel}
                      </span>
                      <p className={`text-xs font-semibold ${dueState === "atrasada" ? "text-rose-700" : "text-slate-600"}`}>
                        {task.prazo_em
                          ? formatDateTime(
                              task.prazo_em,
                            )
                          : "Sem prazo"}
                      </p>

                      {completed ? (
                        <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                          Concluída
                        </span>
                      ) : can_write ? (
                        <button
                          className="rounded-lg bg-[var(--navy)] px-3 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                          disabled={Boolean(
                            completingTaskId,
                          )}
                          onClick={() =>
                            void handleCompleteTask(
                              task,
                            )
                          }
                          type="button"
                        >
                          {completingTaskId ===
                          task.tarefa_id
                            ? "Concluindo..."
                            : "Concluir tarefa"}
                        </button>
                      ) : <span className="text-xs text-slate-500">Pendente</span>}
                      {can_delete && !completed ? (
                        <button
                          className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          disabled={Boolean(deletingTaskId)}
                          onClick={() => void handleDeleteTask(task)}
                          type="button"
                        >
                          {deletingTaskId === task.tarefa_id ? "Excluindo..." : "Excluir tarefa"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {visibleTasks.length > taskVisibleLimit ? (
              <div className="border-t border-slate-100 p-4 text-center">
                <button
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  onClick={() => setTaskVisibleLimit((limit) => limit + 20)}
                  type="button"
                >
                  Carregar mais tarefas ({visibleTasks.length - taskVisibleLimit} restantes)
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>) : null}

      {lossDialog ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !movingOpportunityId) setLossDialog(null);
          }}
        >
          <section
            aria-labelledby="crm-loss-title"
            aria-modal="true"
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6"
            role="dialog"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-rose-700">Encerramento da oportunidade</p>
                <h2 className="mt-1 text-xl font-semibold text-[var(--navy)]" id="crm-loss-title">Por que a oportunidade foi perdida?</h2>
                <p className="mt-2 text-sm text-slate-600">{lossDialog.opportunity.titulo}</p>
              </div>
              <button
                aria-label="Fechar"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
                disabled={Boolean(movingOpportunityId)}
                onClick={() => setLossDialog(null)}
                type="button"
              >×</button>
            </div>

            <label className="mt-5 block text-sm font-semibold text-slate-800" htmlFor="crm-loss-reason">Motivo da perda</label>
            <select
              autoFocus
              className="input mt-2"
              disabled={Boolean(movingOpportunityId) || Boolean(lossDialog.noteSaved)}
              id="crm-loss-reason"
              onChange={(event) => setLossDialog((current) => current ? { ...current, reason: event.target.value as CrmLossReason | "" } : current)}
              value={lossDialog.reason}
            >
              <option value="">Selecione um motivo</option>
              {CRM_LOSS_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
            </select>
            {lossDialog.reason ? <p className="mt-2 text-xs leading-5 text-slate-600">{lossReasonGuidance[lossDialog.reason]}</p> : null}

            {lossDialog.reason === "Outro" ? (
              <div className="mt-4">
                <label className="block text-sm font-semibold text-slate-800" htmlFor="crm-loss-observation">Observação que ficará registrada como nota</label>
                <textarea
                  className="input mt-2 min-h-28 resize-y py-3"
                  disabled={Boolean(movingOpportunityId) || Boolean(lossDialog.noteSaved)}
                  id="crm-loss-observation"
                  maxLength={2000}
                  onChange={(event) => setLossDialog((current) => current ? { ...current, observation: event.target.value } : current)}
                  placeholder="Descreva por que nenhum dos outros motivos se aplica."
                  required
                  value={lossDialog.observation}
                />
                {lossDialog.noteSaved ? <p className="mt-1 text-xs font-medium text-emerald-700">Nota salva. Se o encerramento falhar, tente confirmar novamente sem duplicar a nota.</p> : null}
                <p className="mt-1 text-right text-xs text-slate-500">{lossDialog.observation.length}/2000</p>
              </div>
            ) : null}

            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                disabled={Boolean(movingOpportunityId)}
                onClick={() => setLossDialog(null)}
                type="button"
              >Cancelar</button>
              <button
                className="rounded-xl bg-rose-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!lossDialog.reason || (lossDialog.reason === "Outro" && !lossDialog.observation.trim()) || Boolean(movingOpportunityId)}
                onClick={() => void confirmLoss()}
                type="button"
              >{movingOpportunityId ? "Salvando..." : "Confirmar perda"}</button>
            </div>
          </section>
        </div>
      ) : null}

      <style jsx>{`
        .crm-board-scroll {
          overscroll-behavior-x: contain;
          scrollbar-color: #c8a55b #ebe7df;
          scrollbar-width: thin;
        }

        .crm-board-scroll::-webkit-scrollbar {
          height: 10px;
        }

        .crm-board-scroll::-webkit-scrollbar-track {
          border-radius: 999px;
          background: #ebe7df;
        }

        .crm-board-scroll::-webkit-scrollbar-thumb {
          border: 2px solid #ebe7df;
          border-radius: 999px;
          background: #c8a55b;
        }

        .input {
          width: 100%;
          height: 44px;
          border: 1px solid
            rgb(226 232 240);
          border-radius: 0.75rem;
          background: white;
          padding: 0 0.9rem;
          font-size: 0.875rem;
          color: rgb(71 85 105);
          outline: none;
        }

        .input:focus {
          border-color: var(--gold);
          box-shadow: 0 0 0 4px
            rgb(254 243 199 / 0.5);
        }
      `}</style>
    </div>
  );
}

function FollowUpQueueItem({
  opportunity,
  now,
  canWrite,
  onOpen,
}: {
  opportunity: CrmOpportunityRow;
  now: number;
  canWrite: boolean;
  onOpen: (opportunity: CrmOpportunityRow) => void;
}) {
  const displayName = opportunity.nome_cliente || opportunity.nome_prospect || "Prospect sem nome";
  const plannedAt = opportunity.proxima_acao_em ? Date.parse(opportunity.proxima_acao_em) : Number.NaN;
  const overdue = Number.isFinite(plannedAt) && plannedAt < now;
  const statusLabel = !Number.isFinite(plannedAt)
    ? "Sem prazo"
    : overdue
      ? "Ação vencida"
      : "Sem tarefa ativa";

  return (
    <article className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--gold-dark)]">
            {opportunity.produto_nome || "Produto não informado"} · {opportunity.etapa_nome}
          </p>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${overdue ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-800"}`}>
            {statusLabel}
          </span>
        </div>
        <h3 className="mt-1 truncate text-sm font-semibold text-slate-800">{opportunity.titulo}</h3>
        <p className="mt-1 truncate text-xs text-slate-500">
          {displayName} · {opportunity.responsavel_nome || "Sem responsável"} · {formatCurrency(opportunity.valor_potencial)}
        </p>
        {opportunity.proxima_acao ? <p className="mt-1 truncate text-xs text-slate-600">Próximo passo: {opportunity.proxima_acao}{opportunity.proxima_acao_em ? ` · ${formatDateTime(opportunity.proxima_acao_em)}` : ""}</p> : null}
      </div>
      {canWrite ? (
        <button className="shrink-0 rounded-lg bg-[var(--navy)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--navy-soft)]" onClick={() => onOpen(opportunity)} type="button">
          Agendar follow-up
        </button>
      ) : <span className="shrink-0 text-xs text-slate-500">Aguardando permissão para editar</span>}
    </article>
  );
}

function OpportunityCard({
  opportunity,
  pipeline,
  moving,
  saving,
  creatingTask,
  canWrite,
  canDelete,
  deleting,
  disabled,
  expanded = false,
  initialTaskForm = false,
  onToggleExpanded,
  onMove,
  onUpdate,
  onCreateTask,
  onDelete,
}: {
  opportunity: CrmOpportunityRow;
  pipeline: CrmPipelineRow[];
  moving: boolean;
  saving: boolean;
  creatingTask: boolean;
  canWrite: boolean;
  canDelete: boolean;
  deleting: boolean;
  disabled: boolean;
  expanded?: boolean;
  initialTaskForm?: boolean;
  onToggleExpanded?: () => void;
  onMove: (opportunity: CrmOpportunityRow, stageCode: string) => Promise<string | null>;
  onUpdate: (opportunity: CrmOpportunityRow, form: FormData) => Promise<string | null>;
  onCreateTask: (opportunity: CrmOpportunityRow, event: FormEvent<HTMLFormElement>) => Promise<string | null>;
  onDelete: (opportunity: CrmOpportunityRow) => Promise<void>;
}) {
  const proposalScope = useCrmScope();
  const [editing, setEditing] = useState(false);
  const [taskForm, setTaskForm] = useState(initialTaskForm);
  const [cardFeedback, setCardFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const displayName = opportunity.nome_cliente || opportunity.nome_prospect || "Prospect sem nome";
  const actionTimestamp = opportunity.proxima_acao_em ? Date.parse(opportunity.proxima_acao_em) : Number.NaN;
  const isActionOverdue = Number.isFinite(actionTimestamp) && actionTimestamp < Date.now();
  const taskDueDefault = Number.isFinite(actionTimestamp) && actionTimestamp >= Date.now() + 60_000
    ? toDateTimeLocal(opportunity.proxima_acao_em)
    : toDateTimeLocal(new Date(Date.now() + 60 * 60_000).toISOString());
  const hasDetailsOpen = expanded || editing || taskForm;

  function toggleDetails() {
    setEditing(false);
    setTaskForm(false);
    if (onToggleExpanded) {
      onToggleExpanded();
    } else {
      setCardFeedback(null);
    }
  }

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--gold-dark)]">
          {opportunity.produto_nome || "Produto não informado"}
        </span>
        {opportunity.classificacao === "pendente" ? (
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-1 text-[9px] font-semibold text-amber-900">Pendente de classificação</span>
        ) : (
          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600">{opportunity.probabilidade ?? 0}%</span>
        )}
      </div>

      <h3 className="mt-2 line-clamp-2 text-sm font-semibold leading-5 text-slate-800">{opportunity.titulo}</h3>
      <p className="mt-0.5 truncate text-xs text-slate-500">{displayName}</p>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-sm font-bold text-[var(--navy)]">{formatCurrency(opportunity.valor_potencial)}</span>
        {opportunity.responsavel_nome ? <span className="max-w-[55%] truncate text-[10px] text-slate-500">{opportunity.responsavel_nome}</span> : null}
      </div>

      <select
        aria-label={"Etapa de " + opportunity.titulo}
        className="mt-3 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 outline-none focus:border-[var(--gold)] disabled:opacity-50"
        disabled={disabled || !canWrite}
        id={"card-stage-" + opportunity.oportunidade_id}
        onChange={async (event) => {
          const result = await onMove(opportunity, event.target.value);
          if (result) setCardFeedback({ type: "error", text: result });
          else setCardFeedback(null);
        }}
        value={opportunity.etapa_codigo}
      >
        {pipeline.map((stage) => <option key={stage.etapa_id} value={stage.codigo}>{stage.nome}</option>)}
      </select>

      {opportunity.proxima_acao ? (
        <div className="mt-2 flex items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2">
          <span className={"mt-1 h-2 w-2 shrink-0 rounded-full " + (isActionOverdue ? "bg-rose-500" : "bg-emerald-500")} />
          <p className="min-w-0 flex-1 line-clamp-2 text-[11px] leading-4 text-slate-600">{opportunity.proxima_acao}</p>
          {opportunity.proxima_acao_em ? (
            <span className={"shrink-0 text-[10px] font-medium " + (isActionOverdue ? "text-rose-700" : "text-slate-500")}>{formatDate(opportunity.proxima_acao_em)}</span>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] font-medium text-amber-800">Definir próximo contato</p>
      )}

      {moving ? <p role="status" className="mt-2 text-[10px] font-semibold text-[var(--gold-dark)]">Atualizando etapa...</p> : null}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
        <button aria-expanded={hasDetailsOpen} className="rounded-lg border border-slate-200 px-2.5 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50" onClick={toggleDetails} type="button">
          {hasDetailsOpen ? "Fechar painel" : "Abrir oportunidade"}
        </button>
        {hasDetailsOpen && canWrite ? (
          <>
            <button className="rounded-lg border border-slate-200 px-2.5 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50" disabled={disabled} onClick={() => {
              setCardFeedback(null);
              if (!expanded && onToggleExpanded) onToggleExpanded();
              setEditing((value) => !value);
              setTaskForm(false);
            }} type="button">{editing ? "Fechar edição" : "Editar"}</button>
            <button className="rounded-lg bg-[var(--gold)] px-2.5 py-2 text-[11px] font-bold text-[var(--navy)] disabled:opacity-50" disabled={disabled} onClick={() => {
              setCardFeedback(null);
              if (!expanded && onToggleExpanded) onToggleExpanded();
              setTaskForm((value) => !value);
              setEditing(false);
            }} type="button">{taskForm ? "Fechar tarefa" : "+ Tarefa"}</button>
          </>
        ) : null}
        {canDelete && hasDetailsOpen ? (
          <button className="rounded-lg border border-rose-200 px-2.5 py-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50" disabled={deleting || disabled} onClick={() => void onDelete(opportunity)} type="button">
            {deleting ? "Excluindo..." : "Excluir"}
          </button>
        ) : null}
      </div>

      {cardFeedback ? (
        <p aria-live="polite" className={cardFeedback.type === "error" ? "mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700" : "mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"} role={cardFeedback.type === "error" ? "alert" : "status"}>
          {cardFeedback.text}
        </p>
      ) : null}

      {expanded ? (
        <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
            <a className="font-semibold text-[var(--navy)] underline" href={"/crm/" + opportunity.oportunidade_id + "/formalizacao"}>Proposta e cadastro</a>
            {opportunity.produto_codigo === "CONSORCIO" ? (
              <a className="font-semibold text-[var(--gold-dark)] underline" href={"/consorcio/propostas?scope=" + encodeURIComponent(proposalScope) + "&oportunidade=" + opportunity.oportunidade_id}>Gerar proposta</a>
            ) : null}
          </div>

          <div className="grid gap-2 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-2">
            <p><span className="font-semibold text-slate-500">Responsável: </span>{opportunity.responsavel_nome || "Usuário autenticado"}</p>
            <p><span className="font-semibold text-slate-500">Fechamento previsto: </span>{opportunity.previsao_fechamento ? formatDate(opportunity.previsao_fechamento) : "Não definido"}</p>
            {opportunity.proxima_acao ? (
              <p className="sm:col-span-2">
                <span className="font-semibold text-slate-500">Próxima ação: </span>
                {opportunity.proxima_acao}
                {opportunity.proxima_acao_em ? " · " + formatDateTime(opportunity.proxima_acao_em) : ""}
              </p>
            ) : null}
          </div>

          {opportunity.motivo_perda ? <div className="rounded-lg bg-rose-50 p-2.5"><p className="text-[10px] font-semibold uppercase tracking-wide text-rose-500">Motivo da perda</p><p className="mt-1 text-xs text-rose-700">{opportunity.motivo_perda}</p></div> : null}
          {opportunity.classificacao === "pendente" ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] leading-4 text-amber-900">Este registro aguarda classificação da empresa. A edição fica bloqueada até essa validação.</p> : null}

          {editing && canWrite ? (
            <form className="space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={async (event) => {
              event.preventDefault();
              setCardFeedback(null);
              const form = event.currentTarget;
              const result = await onUpdate(opportunity, new FormData(form));
              if (result) setCardFeedback({ type: "error", text: result });
              else {
                setCardFeedback({ type: "success", text: "Operação salva." });
                setEditing(false);
              }
            }}>
              <CardField label="Próxima ação">
                <textarea className="w-full min-h-[72px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue={opportunity.proxima_acao ?? ""} name="proxima_acao" placeholder="Ex.: ligar para apresentar proposta" />
              </CardField>
              <CardField label="Data/hora da próxima ação">
                <input className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue={toDateTimeLocal(opportunity.proxima_acao_em)} name="proxima_acao_em" type="datetime-local" />
              </CardField>
              <CardField label="Previsão de fechamento">
                <input className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue={opportunity.previsao_fechamento ?? ""} name="previsao_fechamento" type="date" />
              </CardField>
              <button className="w-full rounded-lg bg-[var(--navy)] px-3 py-2.5 text-xs font-semibold text-white disabled:opacity-50" disabled={saving || disabled} type="submit">{saving ? "Salvando..." : "Salvar operação"}</button>
            </form>
          ) : null}

          {taskForm && canWrite ? (
            <form className="space-y-3 rounded-xl border border-amber-100 bg-amber-50/60 p-3" onSubmit={async (event) => {
              setCardFeedback(null);
              const result = await onCreateTask(opportunity, event);
              if (result) setCardFeedback({ type: "error", text: result });
              else {
                setCardFeedback({ type: "success", text: "Tarefa criada e vinculada." });
                setTaskForm(false);
              }
            }}>
              <CardField label="Título da tarefa">
                <input className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue={opportunity.proxima_acao || `Retornar contato com ${displayName}`} name="titulo" placeholder="Ex.: Fazer follow-up" required />
              </CardField>
              <CardField label="Descrição">
                <textarea className="w-full min-h-[64px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" name="descricao" />
              </CardField>
              <div className="grid grid-cols-2 gap-2">
                <CardField label="Tipo">
                  <select className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue="follow_up" name="tipo">
                    <option value="follow_up">Follow-up</option><option value="ligacao">Ligação</option><option value="reuniao">Reunião</option><option value="proposta">Proposta</option><option value="outro">Outro</option>
                  </select>
                </CardField>
                <CardField label="Prioridade">
                  <select className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue="normal" name="prioridade">
                    <option value="baixa">Baixa</option><option value="normal">Normal</option><option value="alta">Alta</option><option value="urgente">Urgente</option>
                  </select>
                </CardField>
              </div>
              <CardField label="Prazo">
                <input className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-[var(--gold)]" defaultValue={taskDueDefault} min={toDateTimeLocal(new Date().toISOString())} name="prazo_em" required type="datetime-local" />
              </CardField>
              <p className="text-[10px] leading-4 text-slate-500">Responsável padrão: responsável da oportunidade; se não houver, o usuário autenticado no portal.</p>
              <button className="w-full rounded-lg bg-[var(--gold)] px-3 py-2.5 text-xs font-bold text-[var(--navy)] disabled:opacity-50" disabled={creatingTask || disabled} type="submit">{creatingTask ? "Criando..." : "Criar tarefa"}</button>
            </form>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
function CardField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </span>

      {children}
    </label>
  );
}

function PriorityBadge({
  priority,
}: {
  priority: string | null;
}) {
  if (!priority) {
    return null;
  }

  const normalized =
    priority.toLowerCase();

  const className =
    normalized === "urgente"
      ? "bg-rose-50 text-rose-700"
      : normalized === "alta"
        ? "bg-amber-50 text-amber-700"
        : normalized === "baixa"
          ? "bg-slate-100 text-slate-500"
          : "bg-blue-50 text-blue-700";

  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${className}`}
    >
      {priority}
    </span>
  );
}

function Metric({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
      <p className="text-[11px] font-medium text-slate-500">
        {label}
      </p>

      <p className="mt-1 text-lg font-semibold leading-6 text-[var(--navy)]">
        {value}
      </p>
    </div>
  );
}
