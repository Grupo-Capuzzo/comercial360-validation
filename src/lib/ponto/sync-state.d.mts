export type SyncMark = {
  commandId: string;
  kind?: string;
  occurredAt?: string;
  offline?: boolean;
  photoState: "coletada" | "indisponivel" | "negada" | "nao_aplicavel";
  photo?: Blob | null;
  uploadedPath?: string;
  serverConfirmedAt?: string;
  status?: "pendente" | "foto_pendente" | "conflito";
  error?: string;
};
export type HistoryMark = {
  id: string;
  command_id?: string;
  tipo: string;
  registrado_em: string;
  ocorrido_em?: string;
  sincronizado_em?: string | null;
  offline?: boolean;
  protocolo?: string;
  evidencia?: { foto?: string; foto_caminho?: string; [key: string]: unknown };
  [key: string]: unknown;
};
export function photoForRegistration(mark: SyncMark): { state: SyncMark["photoState"]; storagePath?: string };
export function photoStillPending(mark: SyncMark): boolean;
export function shouldSendWithOriginalTime(mark: SyncMark, now?: Date): boolean;
export function mergeHistoryMarks(serverMarks: HistoryMark[], localMarks: SyncMark[]): HistoryMark[];
export function syncStateLabel(syncing: boolean, pending: SyncMark[]): string;
export function syncFailureMessage(code: string, mark: SyncMark): string;

