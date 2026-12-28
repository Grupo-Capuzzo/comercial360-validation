export type OfflineModeRecord = {
  userId: string;
  companyId: string;
  kind: string;
  commandId: string;
  occurredAt: string;
  mode?: "real" | "teste";
  testSessionId?: string;
};

export function offlineMode(mark: OfflineModeRecord): "real" | "teste";
export function sameQueueScope(left: OfflineModeRecord, right: OfflineModeRecord): boolean;
export function sameDailySlot(left: OfflineModeRecord, right: OfflineModeRecord, dayForTimestamp: (value: string) => string): boolean;
