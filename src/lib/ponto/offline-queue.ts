export type OfflineMark = {
  commandId: string;
  userId: string;
  companyId: string;
  kind: "entrada" | "pausa" | "retorno" | "saida";
  occurredAt: string;
  offline: boolean;
  location: { state: "coletada" | "indisponivel" | "negada"; latitude?: number; longitude?: number; accuracyMeters?: number };
  photoState: "coletada" | "indisponivel" | "negada" | "nao_aplicavel";
  photo: Blob | null;
  uploadedPath?: string;
  status: "pendente" | "conflito";
  error?: string;
};

type Snapshot = { key: string; userId: string; companyId: string; data: unknown; savedAt: number };
const DATABASE = "ponto-piloto";
const VERSION = 2;
const MARKS = "marcacoes";
const SNAPSHOTS = "snapshots";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MARKS)) db.createObjectStore(MARKS, { keyPath: "commandId" });
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("offline_storage_unavailable"));
    request.onblocked = () => reject(new Error("offline_storage_upgrade_blocked"));
  });
}

function eventDay(value: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function readAll(): Promise<OfflineMark[]> {
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(MARKS, "readonly");
    const request = transaction.objectStore(MARKS).getAll() as IDBRequest<OfflineMark[]>;
    let value: OfflineMark[] = [];
    request.onsuccess = () => { value = request.result; };
    request.onerror = () => reject(request.error ?? new Error("offline_read_failed"));
    transaction.oncomplete = () => { db.close(); resolve(value); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("offline_read_failed")); };
  }));
}

function writeMark(mark: OfflineMark, enforceDailyLimit: boolean): Promise<void> {
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(MARKS, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(MARKS);
    const request = store.getAll() as IDBRequest<OfflineMark[]>;
    let duplicate = false;
    request.onsuccess = () => {
      if (enforceDailyLimit) {
        const day = eventDay(mark.occurredAt);
        duplicate = request.result.some(existing =>
          existing.commandId !== mark.commandId && existing.userId === mark.userId
          && existing.companyId === mark.companyId && existing.kind === mark.kind
          && eventDay(existing.occurredAt) === day,
        );
      }
      if (duplicate) {
        transaction.abort();
        return;
      }
      store.put(mark);
    };
    request.onerror = () => { transaction.abort(); };
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onabort = () => {
      db.close();
      reject(duplicate ? new Error("daily_mark_pending") : transaction.error ?? new Error("offline_write_failed"));
    };
  }));
}

function writeSnapshot(snapshot: Snapshot): Promise<void> {
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(SNAPSHOTS, "readwrite", { durability: "strict" });
    transaction.objectStore(SNAPSHOTS).put(snapshot);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("offline_snapshot_failed")); };
    transaction.onerror = () => { db.close(); reject(transaction.error ?? new Error("offline_snapshot_failed")); };
  }));
}

function readSnapshot<T>(key: string): Promise<T | null> {
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(SNAPSHOTS, "readonly");
    const request = transaction.objectStore(SNAPSHOTS).get(key) as IDBRequest<Snapshot | undefined>;
    let value: Snapshot | undefined;
    request.onsuccess = () => { value = request.result; };
    request.onerror = () => reject(request.error ?? new Error("offline_snapshot_failed"));
    transaction.oncomplete = () => { db.close(); resolve((value?.data as T | undefined) ?? null); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("offline_snapshot_failed")); };
  }));
}

export const offlineQueue = {
  add: async (mark: OfflineMark) => writeMark(mark, true),
  update: async (mark: OfflineMark) => writeMark(mark, false),
  remove: (commandId: string) => openDatabase().then(db => new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(MARKS, "readwrite", { durability: "strict" });
    transaction.objectStore(MARKS).delete(commandId);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("offline_remove_failed")); };
    transaction.onerror = () => { db.close(); reject(transaction.error ?? new Error("offline_remove_failed")); };
  })),
  list: readAll,
  saveSnapshot: (userId: string, companyId: string, data: unknown) => writeSnapshot({
    key: `${userId}:${companyId}`, userId, companyId, data, savedAt: Date.now(),
  }),
  loadSnapshot: <T>(userId: string, companyId: string) => readSnapshot<T>(`${userId}:${companyId}`),
  day: eventDay,
};
