"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.appendJournalEntry = appendJournalEntry;
exports.getJournalEntries = getJournalEntries;
exports.findJournalByTransactionId = findJournalByTransactionId;
exports.hasSuccessfulTransaction = hasSuccessfulTransaction;
exports.guardDuplicateTransaction = guardDuplicateTransaction;
const crypto_1 = require("crypto");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const DATA_DIR = path_1.default.resolve(process.cwd(), "data");
const JOURNAL_FILE = path_1.default.join(DATA_DIR, "journal.json");
const entries = [];
let loaded = false;
function ensureDataDir() {
    fs_1.default.mkdirSync(DATA_DIR, { recursive: true });
}
function cloneEntry(entry) {
    return {
        ...entry,
        meta: entry.meta ? { ...entry.meta } : undefined,
    };
}
function saveJournalState() {
    ensureDataDir();
    const state = {
        version: 1,
        entries: entries.map(cloneEntry),
    };
    fs_1.default.writeFileSync(JOURNAL_FILE, JSON.stringify(state, null, 2), "utf-8");
}
function loadJournalState() {
    if (loaded)
        return;
    loaded = true;
    ensureDataDir();
    if (!fs_1.default.existsSync(JOURNAL_FILE)) {
        saveJournalState();
        return;
    }
    try {
        const raw = fs_1.default.readFileSync(JOURNAL_FILE, "utf-8");
        if (!raw.trim()) {
            saveJournalState();
            return;
        }
        const parsed = JSON.parse(raw);
        entries.length = 0;
        for (const entry of parsed.entries ?? []) {
            if (!entry?.id || !entry?.type)
                continue;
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
    }
    catch (error) {
        console.error("[journal] Failed to load journal.json:", error);
        saveJournalState();
    }
}
function appendJournalEntry(input) {
    loadJournalState();
    const entry = {
        id: (0, crypto_1.randomUUID)(),
        createdAt: new Date().toISOString(),
        ...input,
    };
    entries.push(entry);
    saveJournalState();
    return cloneEntry(entry);
}
function getJournalEntries() {
    loadJournalState();
    return entries.map(cloneEntry);
}
function findJournalByTransactionId(transactionId) {
    loadJournalState();
    return entries.filter((entry) => entry.transactionId === transactionId).map(cloneEntry);
}
function hasSuccessfulTransaction(transactionId) {
    loadJournalState();
    return entries.some((entry) => entry.transactionId === transactionId &&
        entry.status === "SUCCESS" &&
        (entry.type === "BET_PLACED" ||
            entry.type === "WIN_SETTLED" ||
            entry.type === "REFUND_ISSUED"));
}
function guardDuplicateTransaction(transactionId, meta) {
    if (!transactionId)
        return;
    if (!hasSuccessfulTransaction(transactionId))
        return;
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
