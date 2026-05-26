"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FilePersistence = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const DEFAULT_STATE = {
    activeRoundId: null,
    lastCompletedRoundId: null,
    nonce: 0,
    last10: [],
    updatedAt: Date.now(),
};
class FilePersistence {
    dataDir;
    roundsFile;
    stateFile;
    revealsFile;
    eventsFile;
    constructor(baseDir) {
        this.dataDir = baseDir ?? node_path_1.default.resolve(process.cwd(), "data");
        this.roundsFile = node_path_1.default.join(this.dataDir, "rounds.json");
        this.stateFile = node_path_1.default.join(this.dataDir, "state.json");
        this.revealsFile = node_path_1.default.join(this.dataDir, "reveals.json");
        this.eventsFile = node_path_1.default.join(this.dataDir, "events.log");
    }
    async init() {
        await promises_1.default.mkdir(this.dataDir, { recursive: true });
        await this.ensureJsonFile(this.roundsFile, {});
        await this.ensureJsonFile(this.stateFile, DEFAULT_STATE);
        await this.ensureJsonFile(this.revealsFile, {});
        await this.ensureFile(this.eventsFile, "");
    }
    async getState() {
        const raw = await promises_1.default.readFile(this.stateFile, "utf8");
        const parsed = JSON.parse(raw);
        return {
            ...DEFAULT_STATE,
            ...parsed,
            activeRoundId: parsed.activeRoundId ?? null,
            lastCompletedRoundId: parsed.lastCompletedRoundId ?? null,
            nonce: Number.isFinite(parsed.nonce) ? Number(parsed.nonce) : 0,
            last10: Array.isArray(parsed.last10) ? parsed.last10.filter((v) => typeof v === "number") : [],
            updatedAt: Number.isFinite(parsed.updatedAt) ? Number(parsed.updatedAt) : Date.now(),
        };
    }
    async saveState(state) {
        const next = {
            activeRoundId: state.activeRoundId ?? null,
            lastCompletedRoundId: state.lastCompletedRoundId ?? null,
            nonce: Number.isFinite(state.nonce) ? state.nonce : 0,
            last10: Array.isArray(state.last10) ? state.last10.filter((v) => typeof v === "number") : [],
            updatedAt: Date.now(),
        };
        await this.atomicWrite(this.stateFile, JSON.stringify(next, null, 2));
    }
    async saveRound(round) {
        const rounds = await this.readRounds();
        rounds[round.roundId] = round;
        await this.atomicWrite(this.roundsFile, JSON.stringify(rounds, null, 2));
    }
    async updateRound(roundId, patch) {
        const rounds = await this.readRounds();
        const existing = rounds[roundId];
        if (!existing)
            return null;
        const updated = {
            ...existing,
            ...patch,
            roundId: existing.roundId,
        };
        rounds[roundId] = updated;
        await this.atomicWrite(this.roundsFile, JSON.stringify(rounds, null, 2));
        return updated;
    }
    async getRound(roundId) {
        const rounds = await this.readRounds();
        return rounds[roundId] ?? null;
    }
    async getRecentRounds(limit) {
        const rounds = await this.readRounds();
        return Object.values(rounds)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, Math.max(1, limit));
    }
    async saveReveal(reveal) {
        const reveals = await this.readReveals();
        reveals[reveal.roundId] = reveal;
        await this.atomicWrite(this.revealsFile, JSON.stringify(reveals, null, 2));
    }
    async getReveal(roundId) {
        const reveals = await this.readReveals();
        return reveals[roundId] ?? null;
    }
    async getRecentReveals(limit) {
        const reveals = await this.readReveals();
        return Object.values(reveals)
            .sort((a, b) => b.revealedAt - a.revealedAt)
            .slice(0, Math.max(1, limit));
    }
    async appendEvent(event) {
        const line = JSON.stringify(event) + "\n";
        await promises_1.default.appendFile(this.eventsFile, line, "utf8");
    }
    async readRounds() {
        const raw = await promises_1.default.readFile(this.roundsFile, "utf8");
        return JSON.parse(raw);
    }
    async readReveals() {
        const raw = await promises_1.default.readFile(this.revealsFile, "utf8");
        return JSON.parse(raw);
    }
    async ensureJsonFile(filePath, defaultContent) {
        await this.ensureFile(filePath, JSON.stringify(defaultContent, null, 2));
    }
    async ensureFile(filePath, defaultContent) {
        try {
            const raw = await promises_1.default.readFile(filePath, "utf8");
            if (raw.trim().length === 0) {
                await promises_1.default.writeFile(filePath, defaultContent, "utf8");
            }
        }
        catch {
            await promises_1.default.writeFile(filePath, defaultContent, "utf8");
        }
    }
    async atomicWrite(filePath, content) {
        const tmp = `${filePath}.tmp`;
        await promises_1.default.writeFile(tmp, content, "utf8");
        await promises_1.default.rename(tmp, filePath);
    }
}
exports.FilePersistence = FilePersistence;
