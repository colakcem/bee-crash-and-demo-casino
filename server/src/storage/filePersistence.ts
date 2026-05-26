import fs from "node:fs/promises";
import path from "node:path";
import {
  PersistedReveal,
  PersistedRound,
  PersistedState,
  PersistenceAdapter,
  RoundEvent,
} from "../types/persistence";

type RoundsMap = Record<string, PersistedRound>;
type RevealsMap = Record<string, PersistedReveal>;

const DEFAULT_STATE: PersistedState = {
  activeRoundId: null,
  lastCompletedRoundId: null,
  nonce: 0,
  last10: [],
  updatedAt: Date.now(),
};

export class FilePersistence implements PersistenceAdapter {
  private dataDir: string;
  private roundsFile: string;
  private stateFile: string;
  private revealsFile: string;
  private eventsFile: string;

  constructor(baseDir?: string) {
    this.dataDir = baseDir ?? path.resolve(process.cwd(), "data");
    this.roundsFile = path.join(this.dataDir, "rounds.json");
    this.stateFile = path.join(this.dataDir, "state.json");
    this.revealsFile = path.join(this.dataDir, "reveals.json");
    this.eventsFile = path.join(this.dataDir, "events.log");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await this.ensureJsonFile(this.roundsFile, {});
    await this.ensureJsonFile(this.stateFile, DEFAULT_STATE);
    await this.ensureJsonFile(this.revealsFile, {});
    await this.ensureFile(this.eventsFile, "");
  }

  async getState(): Promise<PersistedState> {
    const raw = await fs.readFile(this.stateFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      ...DEFAULT_STATE,
      ...parsed,
      activeRoundId: parsed.activeRoundId ?? null,
      lastCompletedRoundId: parsed.lastCompletedRoundId ?? null,
      nonce: Number.isFinite(parsed.nonce) ? Number(parsed.nonce) : 0,
      last10: Array.isArray(parsed.last10) ? parsed.last10.filter((v): v is number => typeof v === "number") : [],
      updatedAt: Number.isFinite(parsed.updatedAt) ? Number(parsed.updatedAt) : Date.now(),
    };
  }

  async saveState(state: PersistedState): Promise<void> {
    const next: PersistedState = {
      activeRoundId: state.activeRoundId ?? null,
      lastCompletedRoundId: state.lastCompletedRoundId ?? null,
      nonce: Number.isFinite(state.nonce) ? state.nonce : 0,
      last10: Array.isArray(state.last10) ? state.last10.filter((v) => typeof v === "number") : [],
      updatedAt: Date.now(),
    };
    await this.atomicWrite(this.stateFile, JSON.stringify(next, null, 2));
  }

  async saveRound(round: PersistedRound): Promise<void> {
    const rounds = await this.readRounds();
    rounds[round.roundId] = round;
    await this.atomicWrite(this.roundsFile, JSON.stringify(rounds, null, 2));
  }

  async updateRound(roundId: string, patch: Partial<PersistedRound>): Promise<PersistedRound | null> {
    const rounds = await this.readRounds();
    const existing = rounds[roundId];
    if (!existing) return null;

    const updated: PersistedRound = {
      ...existing,
      ...patch,
      roundId: existing.roundId,
    };

    rounds[roundId] = updated;
    await this.atomicWrite(this.roundsFile, JSON.stringify(rounds, null, 2));
    return updated;
  }

  async getRound(roundId: string): Promise<PersistedRound | null> {
    const rounds = await this.readRounds();
    return rounds[roundId] ?? null;
  }

  async getRecentRounds(limit: number): Promise<PersistedRound[]> {
    const rounds = await this.readRounds();
    return Object.values(rounds)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, limit));
  }

  async saveReveal(reveal: PersistedReveal): Promise<void> {
    const reveals = await this.readReveals();
    reveals[reveal.roundId] = reveal;
    await this.atomicWrite(this.revealsFile, JSON.stringify(reveals, null, 2));
  }

  async getReveal(roundId: string): Promise<PersistedReveal | null> {
    const reveals = await this.readReveals();
    return reveals[roundId] ?? null;
  }

  async getRecentReveals(limit: number): Promise<PersistedReveal[]> {
    const reveals = await this.readReveals();
    return Object.values(reveals)
      .sort((a, b) => b.revealedAt - a.revealedAt)
      .slice(0, Math.max(1, limit));
  }

  async appendEvent(event: RoundEvent): Promise<void> {
    const line = JSON.stringify(event) + "\n";
    await fs.appendFile(this.eventsFile, line, "utf8");
  }

  private async readRounds(): Promise<RoundsMap> {
    const raw = await fs.readFile(this.roundsFile, "utf8");
    return JSON.parse(raw) as RoundsMap;
  }

  private async readReveals(): Promise<RevealsMap> {
    const raw = await fs.readFile(this.revealsFile, "utf8");
    return JSON.parse(raw) as RevealsMap;
  }

  private async ensureJsonFile(filePath: string, defaultContent: unknown): Promise<void> {
    await this.ensureFile(filePath, JSON.stringify(defaultContent, null, 2));
  }

  private async ensureFile(filePath: string, defaultContent: string): Promise<void> {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      if (raw.trim().length === 0) {
        await fs.writeFile(filePath, defaultContent, "utf8");
      }
    } catch {
      await fs.writeFile(filePath, defaultContent, "utf8");
    }
  }

  private async atomicWrite(filePath: string, content: string): Promise<void> {
    const tmp = `${filePath}.tmp`;
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, filePath);
  }
}
