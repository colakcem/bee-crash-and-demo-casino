"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.appendAuditEntry = appendAuditEntry;
exports.getAuditEntries = getAuditEntries;
const crypto_1 = require("crypto");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const transactionJournal_1 = require("./transactionJournal");
const DATA_DIR = path_1.default.resolve(process.cwd(), "data");
const AUDIT_FILE = path_1.default.join(DATA_DIR, "audit.json");
const auditEntries = [];
let loaded = false;
function ensureDataDir() {
    fs_1.default.mkdirSync(DATA_DIR, { recursive: true });
}
function cloneEntry(entry) {
    return {
        ...entry,
        details: entry.details ? { ...entry.details } : undefined,
    };
}
function saveAuditState() {
    ensureDataDir();
    const state = {
        version: 1,
        entries: auditEntries.map(cloneEntry),
    };
    fs_1.default.writeFileSync(AUDIT_FILE, JSON.stringify(state, null, 2), "utf-8");
}
function loadAuditState() {
    if (loaded)
        return;
    loaded = true;
    ensureDataDir();
    if (!fs_1.default.existsSync(AUDIT_FILE)) {
        saveAuditState();
        return;
    }
    try {
        const raw = fs_1.default.readFileSync(AUDIT_FILE, "utf-8");
        if (!raw.trim()) {
            saveAuditState();
            return;
        }
        const parsed = JSON.parse(raw);
        auditEntries.length = 0;
        for (const entry of parsed.entries ?? []) {
            if (!entry?.id || !entry?.action)
                continue;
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
    }
    catch (error) {
        console.error("[audit] Failed to load audit.json:", error);
        saveAuditState();
    }
}
function appendAuditEntry(input) {
    loadAuditState();
    const entry = {
        id: (0, crypto_1.randomUUID)(),
        createdAt: new Date().toISOString(),
        ...input,
    };
    auditEntries.push(entry);
    saveAuditState();
    (0, transactionJournal_1.appendJournalEntry)({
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
function getAuditEntries() {
    loadAuditState();
    return auditEntries.map(cloneEntry);
}
