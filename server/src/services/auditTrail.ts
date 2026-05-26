import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { appendJournalEntry } from "./transactionJournal";

export interface AuditEntry {
  id: string;
  action:
    | "TOKEN_ISSUED"
    | "TOKEN_VERIFIED"
    | "SIGNATURE_CHECK"
    | "BET_REQUEST"
    | "WIN_REQUEST"
    | "REFUND_REQUEST"
    | "CALLBACK_ATTEMPT"
    | "CALLBACK_RESULT"
    | "ROUND_LOCK_ACQUIRE"
    | "ROUND_LOCK_RELEASE"
    | "FAIR_COMMIT"
    | "FAIR_REVEAL"
    | "FAIR_VERIFY";
  actor: "SYSTEM" | "PLAYER" | "OPERATOR" | "WEBHOOK";
  result: "SUCCESS" | "FAILED";
  playerId?: string;
  sessionId?: string;
  transactionId?: string;
  roundId?: string;
  ip?: string;
  endpoint?: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

type AuditFileState = {
  version: 1;
  entries: AuditEntry[];
};

const DATA_DIR = path.resolve(process.cwd(), "data");
const AUDIT_FILE = path.join(DATA_DIR, "audit.json");

const auditEntries: AuditEntry[] = [];
let loaded = false;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function cloneEntry(entry: AuditEntry): AuditEntry {
  return {
    ...entry,
    details: entry.details ? { ...entry.details } : undefined,
  };
}

function saveAuditState() {
  ensureDataDir();

  const state: AuditFileState = {
    version: 1,
    entries: auditEntries.map(cloneEntry),
  };

  fs.writeFileSync(AUDIT_FILE, JSON.stringify(state, null, 2), "utf-8");
}

function loadAuditState() {
  if (loaded) return;
  loaded = true;

  ensureDataDir();

  if (!fs.existsSync(AUDIT_FILE)) {
    saveAuditState();
    return;
  }

  try {
    const raw = fs.readFileSync(AUDIT_FILE, "utf-8");
    if (!raw.trim()) {
      saveAuditState();
      return;
    }

    const parsed = JSON.parse(raw) as Partial<AuditFileState>;
    auditEntries.length = 0;

    for (const entry of parsed.entries ?? []) {
      if (!entry?.id || !entry?.action) continue;

      auditEntries.push({
        id: String(entry.id),
        action: entry.action,
        actor: entry.actor,
        result: entry.result,
        playerId: entry.playerId,
        sessionId: entry.sessionId,
        transactionId: entry.transactionId,
        roundId: entry.roundId,
        ip: entry.ip,
        endpoint: entry.endpoint,
        details: entry.details,
        createdAt: entry.createdAt || new Date().toISOString(),
      });
    }
  } catch (error) {
    console.error("[audit] Failed to load audit.json:", error);
    saveAuditState();
  }
}

export function appendAuditEntry(input: Omit<AuditEntry, "id" | "createdAt">): AuditEntry {
  loadAuditState();

  const entry: AuditEntry = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    ...input,
  };

  auditEntries.push(entry);
  saveAuditState();

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: input.result === "SUCCESS" ? "SUCCESS" : "FAILED",
    source: "SYSTEM",
    playerId: input.playerId,
    sessionId: input.sessionId,
    roundId: input.roundId,
    transactionId: input.transactionId,
    message: `${input.action}:${input.result}`,
    meta: {
      actor: input.actor,
      endpoint: input.endpoint,
      ip: input.ip,
    },
  });

  return cloneEntry(entry);
}

export function getAuditEntries(): AuditEntry[] {
  loadAuditState();
  return auditEntries.map(cloneEntry);
}