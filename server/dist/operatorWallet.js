"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.operatorCreateSession = operatorCreateSession;
exports.operatorGetSession = operatorGetSession;
exports.walletBalance = walletBalance;
exports.walletDebit = walletDebit;
exports.walletCredit = walletCredit;
exports.walletRollback = walletRollback;
exports.getAllWalletAccounts = getAllWalletAccounts;
exports.getAllWalletTransactions = getAllWalletTransactions;
exports.getAllOperatorSessions = getAllOperatorSessions;
const crypto_1 = require("crypto");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const DATA_DIR = path_1.default.resolve(process.cwd(), "data");
const WALLET_FILE = path_1.default.join(DATA_DIR, "wallet.json");
const walletAccounts = new Map();
const walletTxByKey = new Map();
const operatorSessions = new Map();
const operatorSessionsById = new Map();
let loaded = false;
function ensureDataDir() {
    fs_1.default.mkdirSync(DATA_DIR, { recursive: true });
}
function cloneAccount(account) {
    return { ...account };
}
function cloneTx(tx) {
    return { ...tx, meta: tx.meta ? { ...tx.meta } : undefined };
}
function cloneSession(session) {
    return { ...session };
}
function saveWalletState() {
    ensureDataDir();
    const state = {
        version: 1,
        accounts: Array.from(walletAccounts.values()).map(cloneAccount),
        transactions: Array.from(walletTxByKey.values()).map(cloneTx),
        sessions: Array.from(operatorSessionsById.values()).map(cloneSession),
    };
    fs_1.default.writeFileSync(WALLET_FILE, JSON.stringify(state, null, 2), "utf-8");
}
function loadWalletState() {
    if (loaded)
        return;
    loaded = true;
    ensureDataDir();
    if (!fs_1.default.existsSync(WALLET_FILE)) {
        saveWalletState();
        return;
    }
    try {
        const raw = fs_1.default.readFileSync(WALLET_FILE, "utf-8");
        if (!raw.trim()) {
            saveWalletState();
            return;
        }
        const parsed = JSON.parse(raw);
        for (const account of parsed.accounts ?? []) {
            if (!account?.playerId)
                continue;
            walletAccounts.set(account.playerId, {
                playerId: String(account.playerId),
                balance: Number(account.balance) || 0,
                currency: String(account.currency || "EUR"),
            });
        }
        for (const tx of parsed.transactions ?? []) {
            if (!tx?.idempotencyKey)
                continue;
            walletTxByKey.set(tx.idempotencyKey, {
                id: String(tx.id || (0, crypto_1.randomUUID)()),
                type: tx.type,
                playerId: String(tx.playerId),
                amount: Number(tx.amount) || 0,
                idempotencyKey: String(tx.idempotencyKey),
                createdAt: Number(tx.createdAt) || Date.now(),
                meta: tx.meta,
            });
        }
        for (const session of parsed.sessions ?? []) {
            if (!session?.token || !session?.sessionId)
                continue;
            const normalized = {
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
    }
    catch (error) {
        console.error("[wallet] Failed to load wallet.json:", error);
        saveWalletState();
    }
}
function getOrCreateAccount(playerId, currency = "EUR") {
    loadWalletState();
    let acc = walletAccounts.get(playerId);
    if (!acc) {
        acc = { playerId, balance: 0, currency };
        walletAccounts.set(playerId, acc);
        saveWalletState();
    }
    return acc;
}
function operatorCreateSession(input) {
    loadWalletState();
    const token = input.token?.trim() || (0, crypto_1.randomUUID)();
    const session = {
        token,
        sessionId: input.sessionId?.trim() || (0, crypto_1.randomUUID)(),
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
function operatorGetSession(tokenOrSessionId) {
    loadWalletState();
    const session = operatorSessions.get(tokenOrSessionId) ??
        operatorSessionsById.get(tokenOrSessionId) ??
        null;
    return session ? cloneSession(session) : null;
}
function walletBalance(playerId) {
    return getOrCreateAccount(playerId).balance;
}
function walletDebit(playerId, amount, idempotencyKey) {
    loadWalletState();
    const existing = walletTxByKey.get(idempotencyKey);
    if (existing) {
        return {
            ok: true,
            tx: cloneTx(existing),
            balance: walletBalance(playerId),
            reused: true,
        };
    }
    const acc = getOrCreateAccount(playerId);
    if (acc.balance < amount) {
        return { ok: false, error: "insufficient_funds", balance: acc.balance };
    }
    acc.balance -= amount;
    const tx = {
        id: (0, crypto_1.randomUUID)(),
        type: "debit",
        playerId,
        amount,
        idempotencyKey,
        createdAt: Date.now(),
    };
    walletTxByKey.set(idempotencyKey, tx);
    saveWalletState();
    return { ok: true, tx: cloneTx(tx), balance: acc.balance, reused: false };
}
function walletCredit(playerId, amount, idempotencyKey) {
    loadWalletState();
    const existing = walletTxByKey.get(idempotencyKey);
    if (existing) {
        return {
            ok: true,
            tx: cloneTx(existing),
            balance: walletBalance(playerId),
            reused: true,
        };
    }
    const acc = getOrCreateAccount(playerId);
    acc.balance += amount;
    const tx = {
        id: (0, crypto_1.randomUUID)(),
        type: "credit",
        playerId,
        amount,
        idempotencyKey,
        createdAt: Date.now(),
    };
    walletTxByKey.set(idempotencyKey, tx);
    saveWalletState();
    return { ok: true, tx: cloneTx(tx), balance: acc.balance, reused: false };
}
function walletRollback(playerId, originalIdempotencyKey, rollbackIdempotencyKey) {
    loadWalletState();
    const existingRollback = walletTxByKey.get(rollbackIdempotencyKey);
    if (existingRollback) {
        return {
            ok: true,
            tx: cloneTx(existingRollback),
            balance: walletBalance(playerId),
            reused: true,
        };
    }
    const original = walletTxByKey.get(originalIdempotencyKey);
    const acc = getOrCreateAccount(playerId);
    if (!original) {
        return { ok: false, error: "original_tx_not_found", balance: acc.balance };
    }
    let delta = 0;
    if (original.type === "debit")
        delta = original.amount;
    else if (original.type === "credit")
        delta = -original.amount;
    else
        return { ok: false, error: "cannot_rollback_rollback", balance: acc.balance };
    if (acc.balance + delta < 0) {
        return { ok: false, error: "rollback_would_overdraw", balance: acc.balance };
    }
    acc.balance += delta;
    const tx = {
        id: (0, crypto_1.randomUUID)(),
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
    return { ok: true, tx: cloneTx(tx), balance: acc.balance, reused: false };
}
function getAllWalletAccounts() {
    loadWalletState();
    return Array.from(walletAccounts.values()).map(cloneAccount);
}
function getAllWalletTransactions() {
    loadWalletState();
    return Array.from(walletTxByKey.values())
        .map(cloneTx)
        .sort((a, b) => b.createdAt - a.createdAt);
}
function getAllOperatorSessions() {
    loadWalletState();
    return Array.from(operatorSessionsById.values())
        .map(cloneSession)
        .sort((a, b) => b.createdAt - a.createdAt);
}
