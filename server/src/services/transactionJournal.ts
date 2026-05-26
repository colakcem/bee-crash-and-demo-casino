import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";

export type JournalEntryType =
  | "LAUNCH_CREATED"
  | "SESSION_VALIDATED"
  | "BET_PLACED"
  | "WIN_SETTLED"
  | "REFUND_ISSUED"
  | "CALLBACK_QUEUED"
  | "CALLBACK_SENT"
  | "CALLBACK_FAILED"
  | "SIGNATURE_VERIFIED"
  | "SIGNATURE_REJECTED"
  | "TRANSACTION_DUPLICATE"
  | "AUDIT_EVENT"
  | "ROUND_LOCK_ACQUIRED"
  | "ROUND_LOCK_REJECTED"
  | "ROUND_LOCK_RELEASED"
  | "FAIR_COMMIT_CREATED"
  | "FAIR_REVEALED"
  | "FAIR_VERIFIED";

export type JournalStatus = "SUCCESS" | "FAILED" | "PENDING";
export type JournalSource = "SYSTEM" | "GAME" | "OPERATOR" | "WEBHOOK";

export interface JournalEntry {
  id: string;
  type: JournalEntryType;
  playerId?: string;
  sessionId?: string;
  roundId?: string;
  transactionId?: string;
  amount?: number;
  currency?: string;
  status: JournalStatus;
  source: JournalSource;
  message?: string;
  meta?: Record<string, unknown>;
  createdAt: string;
}

type JournalFileState = {
  version: 1;
  entries: JournalEntry[];
};

const DATA_DIR = path.resolve(process.cwd(), "data");
const JOURNAL_FILE = path.join(DATA_DIR, "journal.json");

const entries: JournalEntry[] = [];
let loaded = false;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function cloneEntry(entry: JournalEntry): JournalEntry {
  return {
    ...entry,
    meta: entry.meta ? { ...entry.meta } : undefined,
  };
}

function saveJournalState() {
  ensureDataDir();

  const state: JournalFileState = {
    version: 1,
    entries: entries.map(cloneEntry),
  };

  fs.writeFileSync(JOURNAL_FILE, JSON.stringify(state, null, 2), "utf-8");
}

function loadJournalState() {
  if (loaded) return;
  loaded = true;

  ensureDataDir();

  if (!fs.existsSync(JOURNAL_FILE)) {
    saveJournalState();
    return;
  }

  try {
    const raw = fs.readFileSync(JOURNAL_FILE, "utf-8");
    if (!raw.trim()) {
      saveJournalState();
      return;
    }

    const parsed = JSON.parse(raw) as Partial<JournalFileState>;
    entries.length = 0;

    for (const entry of parsed.entries ?? []) {
      if (!entry?.id || !entry?.type) continue;

      entries.push({
        id: String(entry.id),
        type: entry.type,
        playerId: entry.playerId,
        sessionId: entry.sessionId,
        roundId: entry.roundId,
        transactionId: entry.transactionId,
        amount: typeof entry.amount === "number" ? entry.amount : undefined,
        currency: entry.currency,
        status: entry.status,
        source: entry.source,
        message: entry.message,
        meta: entry.meta,
        createdAt: entry.createdAt || new Date().toISOString(),
      });
    }
  } catch (error) {
    console.error("[journal] Failed to load journal.json:", error);
    saveJournalState();
  }
}

export function appendJournalEntry(input: Omit<JournalEntry, "id" | "createdAt">): JournalEntry {
  loadJournalState();

  const entry: JournalEntry = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    ...input,
  };

  entries.push(entry);
  saveJournalState();

  return cloneEntry(entry);
}

export function getJournalEntries(): JournalEntry[] {
  loadJournalState();
  return entries.map(cloneEntry);
}

export function findJournalByTransactionId(transactionId: string): JournalEntry[] {
  loadJournalState();
  return entries.filter((entry) => entry.transactionId === transactionId).map(cloneEntry);
}

export function hasSuccessfulTransaction(transactionId: string): boolean {
  loadJournalState();

  return entries.some(
    (entry) =>
      entry.transactionId === transactionId &&
      entry.status === "SUCCESS" &&
      (entry.type === "BET_PLACED" ||
        entry.type === "WIN_SETTLED" ||
        entry.type === "REFUND_ISSUED")
  );
}

export function guardDuplicateTransaction(transactionId: string, meta?: Record<string, unknown>) {
  if (!transactionId) return;
  if (!hasSuccessfulTransaction(transactionId)) return;

  appendJournalEntry({
    type: "TRANSACTION_DUPLICATE",
    status: "FAILED",
    source: "SYSTEM",
    transactionId,
    message: "Duplicate transaction blocked",
    meta,
  });

  throw new Error(`duplicate_transaction:${transactionId}`);
}