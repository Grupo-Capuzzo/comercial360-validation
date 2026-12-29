import { sameDailySlot } from "@/lib/ponto/offline-scope.mjs";

export type OfflineMark = {
  mode?: "real" | "teste";
  testSessionId?: string;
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
  /** Server acknowledgement is separate from photo upload acknowledgement. */
  serverConfirmedAt?: string;
  serverMarkId?: string;
  status: "pendente" | "foto_pendente" | "conflito";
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
  const mode = mark.mode ?? "real";
  if (mode === "teste" && (!mark.testSessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mark.testSessionId))) return Promise.reject(new Error("test_session_required"));
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(MARKS, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(MARKS);
    const request = store.getAll() as IDBRequest<OfflineMark[]>;
    let duplicate = false;
    request.onsuccess = () => {
      if (enforceDailyLimit) {
        duplicate = request.result.some(existing => sameDailySlot(existing, mark, eventDay));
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

function getOrCreateTestSession(userId: string, companyId: string): Promise<string> {
  return openDatabase().then(db => new Promise((resolve, reject) => {
    const key = `${userId}:${companyId}:sessao-teste`;
    const transaction = db.transaction(SNAPSHOTS, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(SNAPSHOTS);
    const request = store.get(key) as IDBRequest<Snapshot | undefined>;
    let sessionId = "";
    request.onsuccess = () => {
      const current = request.result?.data as { sessionId?: string } | undefined;
      if (current?.sessionId) {
        sessionId = current.sessionId;
        return;
      }
      sessionId = crypto.randomUUID();
      store.put({ key, userId, companyId, data: { sessionId }, savedAt: Date.now() } satisfies Snapshot);
    };
    request.onerror = () => transaction.abort();
    transaction.oncomplete = () => { db.close(); resolve(sessionId); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("test_session_storage_failed")); };
    transaction.onerror = () => { db.close(); reject(transaction.error ?? new Error("test_session_storage_failed")); };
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
  saveSnapshot: (userId: string, companyId: string, data: unknown, mode: "real" | "teste" = "real", sessionId?: string) => writeSnapshot({
    key: mode === "teste" ? `${userId}:${companyId}:teste:${sessionId ?? ""}` : `${userId}:${companyId}`,
    userId, companyId, data, savedAt: Date.now(),
  }),
  loadSnapshot: <T>(userId: string, companyId: string, mode: "real" | "teste" = "real", sessionId?: string) =>
    readSnapshot<T>(mode === "teste" ? `${userId}:${companyId}:teste:${sessionId ?? ""}` : `${userId}:${companyId}`),
  getTestSession: getOrCreateTestSession,
  newTestSession: async (userId: string, companyId: string) => {
    const key = `${userId}:${companyId}:sessao-teste`;
    const sessionId = crypto.randomUUID();
    await writeSnapshot({ key, userId, companyId, data: { sessionId }, savedAt: Date.now() });
    return sessionId;
  },
  day: eventDay,
};

