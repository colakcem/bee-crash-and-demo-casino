// server/src/roundEngine.ts
import { randomUUID } from "crypto";
import { getPersistence } from "./storage/persistence";
import {
  type PersistedBeeSegment,
  type PersistedReveal,
  type PersistedRound,
} from "./types/persistence";
import { generateCrashPoint, generateServerSeed, hashServerSeed } from "./provablyFair";
import { appendJournalEntry } from "./services/transactionJournal";
import { appendAuditEntry } from "./services/auditTrail";

export type RoundStatus = "waiting" | "betting" | "playing" | "post";
export type BeePhase = "flying" | "onFlower";

export type BeeSegment = {
  phase: BeePhase;
  ms: number;
  fromIndex: number;
  toIndex: number;
};

export type FairReveal = {
  roundId: string;
  nonce: number;
  serverSeed: string;
  serverSeedHash: string;
  crashX: number;
  revealedAt: number;
};

export type RoundState = {
  roundId: string;
  status: RoundStatus;

  bettingOpensAt: number;
  bettingClosesAt: number;

  playingStartsAt: number;
  playingEndsAt: number;

  postEndsAt: number;

  crashX: number;
  last10: number[];

  beePlan: BeeSegment[];
  beePlanTotalMs: number;

  // provably-fair
  nonce: number;
  serverSeedHash: string;
};

export type BeeState = {
  collectingOn: boolean;
  beePhase: BeePhase;
  beeFromIndex: number;
  beeToIndex: number;
  collectMsTotal: number;
  phaseStartsAt: number;
  phaseEndsAt: number;
};

export type XSpeedStep = {
  untilX: number;
  slopePerSec: number;
};

export type EngineConfig = {
  PREP_SECONDS: number;
  BETTING_SECONDS: number;
  POST_SECONDS: number;

  FLOWER_COUNT: number;
  START_DELAY_MS: number;
  ON_FLOWER_MIN_MS: number;
  ON_FLOWER_MAX_MS: number;
  FLY_MIN_MS: number;
  FLY_MAX_MS: number;
  P_CHANGE_FLOWER: number;

  MAX_CRASH_X: number;
  X_SPEED_STEPS: XSpeedStep[];

  revealHistoryLimit?: number;
};

export type PlayerLike = {
  hasBet: boolean;
  betAmount: number;
  betRoundId: string | null;

  cashed: boolean;
  cashoutAtX: number | null;
  lastWin: number | null;

  balance: number;
};

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n));
}

function hashToUint32(str: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rngInt(rng: () => number, min: number, max: number) {
  const a = Math.ceil(min);
  const b = Math.floor(max);
  return Math.floor(rng() * (b - a + 1)) + a;
}


function sanitizeSpeedSteps(steps: XSpeedStep[]) {
  const fallback: XSpeedStep[] = [
    { untilX: 4, slopePerSec: 0.09 },
    { untilX: 10, slopePerSec: 0.175 },
    { untilX: 20, slopePerSec: 0.35 },
    { untilX: 50, slopePerSec: 0.8 },
    { untilX: 100, slopePerSec: 1.8 },
    { untilX: 1000, slopePerSec: 4.5 },
  ];

  const source = Array.isArray(steps) && steps.length > 0 ? steps : fallback;

  return source
    .filter((step) => Number.isFinite(step.untilX) && step.untilX > 1 && Number.isFinite(step.slopePerSec) && step.slopePerSec > 0)
    .sort((a, b) => a.untilX - b.untilX);
}

export class RoundEngine {
  private cfg: EngineConfig;
  private nonce = 0;
  private state!: RoundState;
  private currentServerSeed = "";
  private reveals: FairReveal[] = [];
  private initialized = false;
  private lastCompletedRoundId: string | null = null;
  private persistenceChain: Promise<void> = Promise.resolve();

  constructor(cfg: EngineConfig) {
    this.cfg = {
      ...cfg,
      X_SPEED_STEPS: sanitizeSpeedSteps(cfg.X_SPEED_STEPS),
      MAX_CRASH_X: Number.isFinite(cfg.MAX_CRASH_X) && cfg.MAX_CRASH_X > 1 ? cfg.MAX_CRASH_X : 1000,
    };
  }

  async init() {
    const persistence = getPersistence();
    const [persistedState, revealHistory] = await Promise.all([
      persistence.getState(),
      persistence.getRecentReveals(this.cfg.revealHistoryLimit ?? 20),
    ]);

    this.reveals = revealHistory.map((reveal) => this.fromPersistedReveal(reveal));
    this.lastCompletedRoundId = persistedState.lastCompletedRoundId;

    const activeRoundId = persistedState.activeRoundId;
    const persistedRound = activeRoundId ? await persistence.getRound(activeRoundId) : null;

    if (persistedRound) {
      this.restoreFromPersistedRound(persistedRound, persistedState.last10);

      appendJournalEntry({
        type: "AUDIT_EVENT",
        status: "SUCCESS",
        source: "SYSTEM",
        roundId: persistedRound.roundId,
        message: "Round state restored from persistence",
        meta: {
          event: "ROUND_STATE_RESTORED",
          status: persistedRound.status,
          nonce: persistedRound.nonce,
        },
      });
    } else {
      this.nonce = persistedState.nonce ?? 0;
      this.state = this.makeNewRound(persistedState.last10 ?? []);
      await this.persistSnapshot();
    }

    this.initialized = true;
  }

  getState() {
    if (!this.initialized) {
      throw new Error("RoundEngine not initialized");
    }
    return this.state;
  }

  getFairCurrent() {
    if (!this.initialized) {
      throw new Error("RoundEngine not initialized");
    }

    return {
      roundId: this.state.roundId,
      nonce: this.state.nonce,
      serverSeedHash: this.state.serverSeedHash,
      status: this.state.status,
      bettingOpensAt: this.state.bettingOpensAt,
      bettingClosesAt: this.state.bettingClosesAt,
      playingStartsAt: this.state.playingStartsAt,
      postEndsAt: this.state.postEndsAt,
    };
  }

  getFairReveal(roundId?: string) {
    if (!roundId) {
      return this.reveals[0] ?? null;
    }
    return this.reveals.find((r) => r.roundId === roundId) ?? null;
  }

  getFairHistory(limit = 10) {
    return this.reveals.slice(0, Math.max(1, limit));
  }

  private queuePersistence(task: () => Promise<void>) {
    this.persistenceChain = this.persistenceChain
      .then(task)
      .catch((error) => {
        console.error("[persistence]", error);
      });
  }

  private async persistSnapshot() {
    const persistence = getPersistence();
    await persistence.saveRound(this.toPersistedRound(this.state));
    await persistence.saveState({
      activeRoundId: this.state.roundId,
      lastCompletedRoundId: this.lastCompletedRoundId,
      nonce: this.nonce,
      last10: [...this.state.last10],
      updatedAt: Date.now(),
    });
  }

  private toPersistedRound(state: RoundState): PersistedRound {
    return {
      roundId: state.roundId,
      status: state.status,
      hash: state.serverSeedHash,
      serverSeed: this.currentServerSeed,
      crashPoint: state.crashX,
      createdAt: state.bettingOpensAt - this.cfg.PREP_SECONDS * 1000,
      bettingOpensAt: state.bettingOpensAt,
      bettingClosesAt: state.bettingClosesAt,
      playingStartsAt: state.playingStartsAt,
      playingEndsAt: state.playingEndsAt,
      postEndsAt: state.postEndsAt,
      last10: [...state.last10],
      beePlan: state.beePlan.map((segment) => ({ ...segment })),
      beePlanTotalMs: state.beePlanTotalMs,
      nonce: state.nonce,
      serverSeedHash: state.serverSeedHash,
      revealedAt: this.reveals.find((reveal) => reveal.roundId === state.roundId)?.revealedAt,
    };
  }

  private fromPersistedRound(round: PersistedRound, fallbackLast10: number[]): RoundState {
    return {
      roundId: round.roundId,
      status: round.status,
      bettingOpensAt: round.bettingOpensAt,
      bettingClosesAt: round.bettingClosesAt,
      playingStartsAt: round.playingStartsAt,
      playingEndsAt: round.playingEndsAt,
      postEndsAt: round.postEndsAt,
      crashX: Math.min(round.crashPoint, this.cfg.MAX_CRASH_X),
      last10: [...(round.last10?.length ? round.last10 : fallbackLast10)],
      beePlan: round.beePlan.map((segment) => ({ ...segment })),
      beePlanTotalMs: round.beePlanTotalMs,
      nonce: round.nonce,
      serverSeedHash: round.serverSeedHash,
    };
  }

  private toPersistedReveal(reveal: FairReveal): PersistedReveal {
    return {
      roundId: reveal.roundId,
      nonce: reveal.nonce,
      serverSeed: reveal.serverSeed,
      serverSeedHash: reveal.serverSeedHash,
      crashX: reveal.crashX,
      revealedAt: reveal.revealedAt,
    };
  }

  private fromPersistedReveal(reveal: PersistedReveal): FairReveal {
    return {
      roundId: reveal.roundId,
      nonce: reveal.nonce,
      serverSeed: reveal.serverSeed,
      serverSeedHash: reveal.serverSeedHash,
      crashX: reveal.crashX,
      revealedAt: reveal.revealedAt,
    };
  }

  private restoreFromPersistedRound(round: PersistedRound, fallbackLast10: number[]) {
    this.nonce = round.nonce;
    this.currentServerSeed = round.serverSeed ?? "";
    this.state = this.fromPersistedRound(round, fallbackLast10);
  }

  private pushReveal() {
    const reveal: FairReveal = {
      roundId: this.state.roundId,
      nonce: this.state.nonce,
      serverSeed: this.currentServerSeed,
      serverSeedHash: this.state.serverSeedHash,
      crashX: this.state.crashX,
      revealedAt: Date.now(),
    };

    this.reveals.unshift(reveal);

    appendJournalEntry({
      type: "FAIR_REVEALED",
      status: "SUCCESS",
      source: "SYSTEM",
      roundId: reveal.roundId,
      message: "Provably fair reveal stored",
      meta: {
        nonce: reveal.nonce,
        serverSeedHash: reveal.serverSeedHash,
        serverSeed: reveal.serverSeed,
        crashX: reveal.crashX,
        revealedAt: reveal.revealedAt,
      },
    });

    appendAuditEntry({
      action: "FAIR_REVEAL",
      actor: "SYSTEM",
      result: "SUCCESS",
      roundId: reveal.roundId,
      details: {
        nonce: reveal.nonce,
        serverSeedHash: reveal.serverSeedHash,
        crashX: reveal.crashX,
        revealedAt: reveal.revealedAt,
      },
    });

    const max = this.cfg.revealHistoryLimit ?? 20;
    if (this.reveals.length > max) {
      this.reveals.length = max;
    }

    this.queuePersistence(async () => {
      const persistence = getPersistence();
      await persistence.saveReveal(this.toPersistedReveal(reveal));
      await persistence.updateRound(reveal.roundId, {
        revealedAt: reveal.revealedAt,
      });
      await persistence.appendEvent({
        id: randomUUID(),
        type: "round_revealed",
        roundId: reveal.roundId,
        at: reveal.revealedAt,
        payload: {
          nonce: reveal.nonce,
          crashX: reveal.crashX,
        },
      });
    });
  }

  private xFromCollectSeconds(collectSec: number): number {
    if (collectSec <= 0) return 1.0;

    const steps = this.cfg.X_SPEED_STEPS;
    let remaining = collectSec;
    let fromX = 1.0;

    for (const step of steps) {
      const span = Math.max(0, step.untilX - fromX);
      if (span <= 0) {
        fromX = Math.max(fromX, step.untilX);
        continue;
      }

      const secondsForStep = span / step.slopePerSec;
      if (remaining <= secondsForStep) {
        return fromX + remaining * step.slopePerSec;
      }

      remaining -= secondsForStep;
      fromX = step.untilX;
    }

    const lastSlope = steps[steps.length - 1]?.slopePerSec ?? 1;
    return fromX + remaining * lastSlope;
  }

  private collectSecondsToReachX(targetX: number): number {
    if (targetX <= 1.0) return 0;

    const cappedTarget = Math.min(targetX, this.cfg.MAX_CRASH_X);
    const steps = this.cfg.X_SPEED_STEPS;
    let totalSeconds = 0;
    let fromX = 1.0;

    for (const step of steps) {
      const stepEndX = Math.max(fromX, step.untilX);
      if (cappedTarget <= stepEndX) {
        return totalSeconds + (cappedTarget - fromX) / step.slopePerSec;
      }

      totalSeconds += (stepEndX - fromX) / step.slopePerSec;
      fromX = stepEndX;
    }

    const lastSlope = steps[steps.length - 1]?.slopePerSec ?? 1;
    return totalSeconds + (cappedTarget - fromX) / lastSlope;
  }

  private buildBeePlan(roundId: string, crashX: number): { plan: BeeSegment[]; totalMs: number } {
    const {
      FLOWER_COUNT,
      START_DELAY_MS,
      ON_FLOWER_MIN_MS,
      ON_FLOWER_MAX_MS,
      FLY_MIN_MS,
      FLY_MAX_MS,
      P_CHANGE_FLOWER,
    } = this.cfg;

    if (crashX <= 1.0) return { plan: [], totalMs: 0 };

    const seed = hashToUint32(roundId);
    const rng = mulberry32(seed);
    const needCollectMs = Math.ceil(this.collectSecondsToReachX(crashX) * 1000);

    const plan: BeeSegment[] = [];
    let totalMs = 0;
    let currentFlower = 0;

    plan.push({
      phase: "flying",
      ms: START_DELAY_MS,
      fromIndex: currentFlower,
      toIndex: currentFlower,
    });
    totalMs += START_DELAY_MS;

    let remainingCollect = needCollectMs;

    while (remainingCollect > 0) {
      const desiredOn = rngInt(rng, ON_FLOWER_MIN_MS, ON_FLOWER_MAX_MS);
      const onMs = Math.min(desiredOn, remainingCollect);

      plan.push({
        phase: "onFlower",
        ms: onMs,
        fromIndex: currentFlower,
        toIndex: currentFlower,
      });
      totalMs += onMs;
      remainingCollect -= onMs;

      if (remainingCollect <= 0) break;

      const change = rng() < P_CHANGE_FLOWER;
      let nextFlower = currentFlower;

      if (change) {
        const offset = rngInt(rng, 1, FLOWER_COUNT - 1);
        nextFlower = (currentFlower + offset) % FLOWER_COUNT;
      }

      if (nextFlower !== currentFlower) {
        const flyMs = rngInt(rng, FLY_MIN_MS, FLY_MAX_MS);
        plan.push({
          phase: "flying",
          ms: flyMs,
          fromIndex: currentFlower,
          toIndex: nextFlower,
        });
        totalMs += flyMs;
        currentFlower = nextFlower;
      }
    }

    return { plan, totalMs };
  }

  getBeeState(now: number): BeeState {
    if (!this.initialized || this.state.status !== "playing" || this.state.beePlanTotalMs <= 0) {
      return {
        collectingOn: false,
        beePhase: "flying",
        beeFromIndex: 0,
        beeToIndex: 0,
        collectMsTotal: 0,
        phaseStartsAt: this.state?.playingStartsAt ?? now,
        phaseEndsAt: this.state?.playingStartsAt ?? now,
      };
    }

    const t = clamp(now - this.state.playingStartsAt, 0, this.state.beePlanTotalMs);

    let acc = 0;
    let collect = 0;

    for (let i = 0; i < this.state.beePlan.length; i++) {
      const seg = this.state.beePlan[i];
      const segStart = acc;
      const segEnd = acc + seg.ms;

      if (t < segEnd || i === this.state.beePlan.length - 1) {
        const within = clamp(t - segStart, 0, seg.ms);

        if (seg.phase === "onFlower") {
          collect += within;
        }

        return {
          collectingOn: seg.phase === "onFlower",
          beePhase: seg.phase,
          beeFromIndex: seg.fromIndex,
          beeToIndex: seg.toIndex,
          collectMsTotal: collect,
          phaseStartsAt: this.state.playingStartsAt + segStart,
          phaseEndsAt: this.state.playingStartsAt + segEnd,
        };
      }

      if (seg.phase === "onFlower") collect += seg.ms;
      acc = segEnd;
    }

    const last = this.state.beePlan[this.state.beePlan.length - 1];
    return {
      collectingOn: last?.phase === "onFlower",
      beePhase: last?.phase ?? "flying",
      beeFromIndex: last?.fromIndex ?? 0,
      beeToIndex: last?.toIndex ?? 0,
      collectMsTotal: collect,
      phaseStartsAt: this.state.playingEndsAt,
      phaseEndsAt: this.state.playingEndsAt,
    };
  }

  computeCurrentX(now = Date.now()): number {
    if (!this.initialized || this.state.status !== "playing") return 1.0;
    if (this.state.crashX <= 1.0) return 1.0;

    const bee = this.getBeeState(now);
    const collectSec = bee.collectMsTotal / 1000;
    const x = this.xFromCollectSeconds(collectSec);
    return Math.min(x, this.cfg.MAX_CRASH_X, this.state.crashX);
  }

  private makeNewRound(last10: number[]): RoundState {
    const now = Date.now();
    const roundId = randomUUID();

    this.nonce += 1;
    this.currentServerSeed = generateServerSeed();
    const serverSeedHash = hashServerSeed(this.currentServerSeed);
    let crashX = generateCrashPoint(this.currentServerSeed, this.nonce);
    if (!Number.isFinite(crashX) || crashX < 1) crashX = 1;
    crashX = Math.min(crashX, this.cfg.MAX_CRASH_X);

    const bettingOpensAt = now + this.cfg.PREP_SECONDS * 1000;
    const bettingClosesAt = bettingOpensAt + this.cfg.BETTING_SECONDS * 1000;

    console.log(
      `NEW ROUND ${roundId} | nonce=${this.nonce} | hash=${serverSeedHash.slice(0, 12)}… | CRASH AT ${crashX.toFixed(2)}x`
    );

    appendJournalEntry({
      type: "FAIR_COMMIT_CREATED",
      status: "SUCCESS",
      source: "SYSTEM",
      roundId,
      message: "Provably fair commit created",
      meta: {
        nonce: this.nonce,
        serverSeedHash,
      },
    });

    appendAuditEntry({
      action: "FAIR_COMMIT",
      actor: "SYSTEM",
      result: "SUCCESS",
      roundId,
      details: {
        nonce: this.nonce,
        serverSeedHash,
      },
    });

    const playingStartsAt = bettingClosesAt;
    const { plan, totalMs } = this.buildBeePlan(roundId, crashX);
    const playingEndsAt = playingStartsAt + totalMs;
    const postEndsAt = playingEndsAt + this.cfg.POST_SECONDS * 1000;

    const nextState: RoundState = {
      roundId,
      status: "waiting",
      bettingOpensAt,
      bettingClosesAt,
      playingStartsAt,
      playingEndsAt,
      postEndsAt,
      crashX,
      last10: [...last10],
      beePlan: plan,
      beePlanTotalMs: totalMs,
      nonce: this.nonce,
      serverSeedHash,
    };

    this.queuePersistence(async () => {
      const persistence = getPersistence();
      await persistence.saveRound(this.toPersistedRound(nextState));
      await persistence.saveState({
        activeRoundId: nextState.roundId,
        lastCompletedRoundId: this.lastCompletedRoundId,
        nonce: this.nonce,
        last10: [...nextState.last10],
        updatedAt: Date.now(),
      });
      await persistence.appendEvent({
        id: randomUUID(),
        type: "round_created",
        roundId,
        at: now,
        payload: {
          nonce: this.nonce,
          serverSeedHash,
          crashX,
        },
      });
    });

    return nextState;
  }

  private markTransition(eventType: "round_betting_opened" | "round_started" | "round_crashed" | "round_completed") {
    const snapshot = this.toPersistedRound(this.state);
    const lastCompletedRoundId = this.lastCompletedRoundId;

    this.queuePersistence(async () => {
      const persistence = getPersistence();
      await persistence.saveRound(snapshot);
      await persistence.saveState({
        activeRoundId: snapshot.roundId,
        lastCompletedRoundId,
        nonce: this.nonce,
        last10: [...snapshot.last10],
        updatedAt: Date.now(),
      });
      await persistence.appendEvent({
        id: randomUUID(),
        type: eventType,
        roundId: snapshot.roundId,
        at: Date.now(),
        payload:
          eventType === "round_crashed"
            ? { crashX: snapshot.crashPoint, nonce: snapshot.nonce }
            : { status: snapshot.status, nonce: snapshot.nonce },
      });
    });
  }

  private transition(now: number, players?: Map<string, PlayerLike>) {
    if (this.state.status === "waiting" && now >= this.state.bettingOpensAt) {
      this.state.status = "betting";
      this.markTransition("round_betting_opened");
      return;
    }

    if (this.state.status === "betting" && now >= this.state.bettingClosesAt) {
      this.state.status = "playing";
      this.markTransition("round_started");
      return;
    }

    if (this.state.status === "playing") {
      const xNow = this.computeCurrentX(now);
      if (xNow >= this.state.crashX - 1e-9 && now >= this.state.playingStartsAt) {
        this.state.status = "post";
        this.state.last10.unshift(this.state.crashX);
        if (this.state.last10.length > 10) this.state.last10.pop();
        this.lastCompletedRoundId = this.state.roundId;
        this.markTransition("round_crashed");
        this.pushReveal();
        return;
      }
    }

    if (this.state.status === "playing" && now >= this.state.playingEndsAt) {
      this.state.status = "post";
      this.state.last10.unshift(this.state.crashX);
      if (this.state.last10.length > 10) this.state.last10.pop();
      this.lastCompletedRoundId = this.state.roundId;
      this.markTransition("round_completed");
      this.pushReveal();
      return;
    }

    if (this.state.status === "post" && now >= this.state.postEndsAt) {
      const next = this.makeNewRound([...this.state.last10]);
      this.state = next;

      if (players) {
        for (const p of players.values()) {
          p.hasBet = false;
          p.betAmount = 0;
          p.betRoundId = null;
          p.cashed = false;
          p.cashoutAtX = null;
          p.lastWin = null;
        }
      }
    }
  }

  tick(now: number, players?: Map<string, PlayerLike>) {
    if (!this.initialized) return;
    this.transition(now, players);
  }
}
