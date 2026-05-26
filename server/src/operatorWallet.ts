import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";

export type WalletTxType = "debit" | "credit" | "rollback";

export type WalletTx = {
  id: string;
  type: WalletTxType;
  playerId: string;
  amount: number;
  idempotencyKey: string;
  createdAt: number;
  meta?: Record<string, unknown>;
};

export type WalletAccount = {
  playerId: string;
  balance: number;
  currency: string;
};

export type OperatorSession = {
  token: string;
  sessionId: string;
  operatorId: string;
  playerId: string;
  currency: string;
  createdAt: number;
};

type WalletFileState = {
  version: 1;
  accounts: WalletAccount[];
  transactions: WalletTx[];
  sessions: OperatorSession[];
};

const DATA_DIR = path.resolve(process.cwd(), "data");
const WALLET_FILE = path.join(DATA_DIR, "wallet.json");

const walletAccounts = new Map<string, WalletAccount>();
const walletTxByKey = new Map<string, WalletTx>();
const operatorSessions = new Map<string, OperatorSession>();
const operatorSessionsById = new Map<string, OperatorSession>();

let loaded = false;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function cloneAccount(account: WalletAccount): WalletAccount {
  return { ...account };
}

function cloneTx(tx: WalletTx): WalletTx {
  return { ...tx, meta: tx.meta ? { ...tx.meta } : undefined };
}

function cloneSession(session: OperatorSession): OperatorSession {
  return { ...session };
}

function saveWalletState() {
  ensureDataDir();

  const state: WalletFileState = {
    version: 1,
    accounts: Array.from(walletAccounts.values()).map(cloneAccount),
    transactions: Array.from(walletTxByKey.values()).map(cloneTx),
    sessions: Array.from(operatorSessionsById.values()).map(cloneSession),
  };

  fs.writeFileSync(WALLET_FILE, JSON.stringify(state, null, 2), "utf-8");
}

function loadWalletState() {
  if (loaded) return;
  loaded = true;

  ensureDataDir();

  if (!fs.existsSync(WALLET_FILE)) {
    saveWalletState();
    return;
  }

  try {
    const raw = fs.readFileSync(WALLET_FILE, "utf-8");
    if (!raw.trim()) {
      saveWalletState();
      return;
    }

    const parsed = JSON.parse(raw) as Partial<WalletFileState>;

    for (const account of parsed.accounts ?? []) {
      if (!account?.playerId) continue;
      walletAccounts.set(account.playerId, {
        playerId: String(account.playerId),
        balance: Number(account.balance) || 0,
        currency: String(account.currency || "EUR"),
      });
    }

    for (const tx of parsed.transactions ?? []) {
      if (!tx?.idempotencyKey) continue;
      walletTxByKey.set(tx.idempotencyKey, {
        id: String(tx.id || randomUUID()),
        type: tx.type,
        playerId: String(tx.playerId),
        amount: Number(tx.amount) || 0,
        idempotencyKey: String(tx.idempotencyKey),
        createdAt: Number(tx.createdAt) || Date.now(),
        meta: tx.meta,
      });
    }

    for (const session of parsed.sessions ?? []) {
      if (!session?.token || !session?.sessionId) continue;

      const normalized: OperatorSession = {
        token: String(session.token),
        sessionId: String(session.sessionId),
        operatorId: String(session.operatorId || "demo-operator"),
        playerId: String(session.playerId),
        currency: String(session.currency || "EUR"),
        createdAt: Number(session.createdAt) || Date.now(),
      };

      operatorSessions.set(normalized.token, normalized);
      operatorSessionsById.set(normalized.sessionId, normalized);
    }
  } catch (error) {
    console.error("[wallet] Failed to load wallet.json:", error);
    saveWalletState();
  }
}

function getOrCreateAccount(playerId: string, currency = "EUR"): WalletAccount {
  loadWalletState();

  let acc = walletAccounts.get(playerId);
  if (!acc) {
    acc = { playerId, balance: 0, currency };
    walletAccounts.set(playerId, acc);
    saveWalletState();
  }

  return acc;
}

export function operatorCreateSession(input: {
  playerId: string;
  currency?: string;
  token?: string;
  operatorId?: string;
  sessionId?: string;
}): OperatorSession {
  loadWalletState();

  const token = input.token?.trim() || randomUUID();

  const session: OperatorSession = {
    token,
    sessionId: input.sessionId?.trim() || randomUUID(),
    operatorId: input.operatorId?.trim() || "demo-operator",
    playerId: input.playerId,
    currency: input.currency?.trim() || "EUR",
    createdAt: Date.now(),
  };

  operatorSessions.set(token, session);
  operatorSessionsById.set(session.sessionId, session);
  getOrCreateAccount(input.playerId, session.currency);
  saveWalletState();

  return cloneSession(session);
}

export function operatorGetSession(tokenOrSessionId: string): OperatorSession | null {
  loadWalletState();

  const session =
    operatorSessions.get(tokenOrSessionId) ??
    operatorSessionsById.get(tokenOrSessionId) ??
    null;

  return session ? cloneSession(session) : null;
}

export function walletBalance(playerId: string): number {
  return getOrCreateAccount(playerId).balance;
}

export function walletDebit(playerId: string, amount: number, idempotencyKey: string) {
  loadWalletState();

  const existing = walletTxByKey.get(idempotencyKey);
  if (existing) {
    return {
      ok: true as const,
      tx: cloneTx(existing),
      balance: walletBalance(playerId),
      reused: true as const,
    };
  }

  const acc = getOrCreateAccount(playerId);

  if (acc.balance < amount) {
    return { ok: false as const, error: "insufficient_funds" as const, balance: acc.balance };
  }

  acc.balance -= amount;

  const tx: WalletTx = {
    id: randomUUID(),
    type: "debit",
    playerId,
    amount,
    idempotencyKey,
    createdAt: Date.now(),
  };

  walletTxByKey.set(idempotencyKey, tx);
  saveWalletState();

  return { ok: true as const, tx: cloneTx(tx), balance: acc.balance, reused: false as const };
}

export function walletCredit(playerId: string, amount: number, idempotencyKey: string) {
  loadWalletState();

  const existing = walletTxByKey.get(idempotencyKey);
  if (existing) {
    return {
      ok: true as const,
      tx: cloneTx(existing),
      balance: walletBalance(playerId),
      reused: true as const,
    };
  }

  const acc = getOrCreateAccount(playerId);
  acc.balance += amount;

  const tx: WalletTx = {
    id: randomUUID(),
    type: "credit",
    playerId,
    amount,
    idempotencyKey,
    createdAt: Date.now(),
  };

  walletTxByKey.set(idempotencyKey, tx);
  saveWalletState();

  return { ok: true as const, tx: cloneTx(tx), balance: acc.balance, reused: false as const };
}

export function walletRollback(
  playerId: string,
  originalIdempotencyKey: string,
  rollbackIdempotencyKey: string
) {
  loadWalletState();

  const existingRollback = walletTxByKey.get(rollbackIdempotencyKey);
  if (existingRollback) {
    return {
      ok: true as const,
      tx: cloneTx(existingRollback),
      balance: walletBalance(playerId),
      reused: true as const,
    };
  }

  const original = walletTxByKey.get(originalIdempotencyKey);
  const acc = getOrCreateAccount(playerId);

  if (!original) {
    return { ok: false as const, error: "original_tx_not_found" as const, balance: acc.balance };
  }

  let delta = 0;

  if (original.type === "debit") delta = original.amount;
  else if (original.type === "credit") delta = -original.amount;
  else return { ok: false as const, error: "cannot_rollback_rollback" as const, balance: acc.balance };

  if (acc.balance + delta < 0) {
    return { ok: false as const, error: "rollback_would_overdraw" as const, balance: acc.balance };
  }

  acc.balance += delta;

  const tx: WalletTx = {
    id: randomUUID(),
    type: "rollback",
    playerId,
    amount: Math.abs(delta),
    idempotencyKey: rollbackIdempotencyKey,
    createdAt: Date.now(),
    meta: {
      originalIdempotencyKey,
      direction: delta >= 0 ? "refund" : "revoke_credit",
    },
  };

  walletTxByKey.set(rollbackIdempotencyKey, tx);
  saveWalletState();

  return { ok: true as const, tx: cloneTx(tx), balance: acc.balance, reused: false as const };
}

export function getAllWalletAccounts(): WalletAccount[] {
  loadWalletState();
  return Array.from(walletAccounts.values()).map(cloneAccount);
}

export function getAllWalletTransactions(): WalletTx[] {
  loadWalletState();

  return Array.from(walletTxByKey.values())
    .map(cloneTx)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getAllOperatorSessions(): OperatorSession[] {
  loadWalletState();

  return Array.from(operatorSessionsById.values())
    .map(cloneSession)
    .sort((a, b) => b.createdAt - a.createdAt);
}