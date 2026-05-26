export type PersistedRoundStatus = "waiting" | "betting" | "playing" | "post";

export interface PersistedBeeSegment {
  phase: "flying" | "onFlower";
  ms: number;
  fromIndex: number;
  toIndex: number;
}

export interface PersistedRound {
  roundId: string;
  status: PersistedRoundStatus;
  hash: string;
  serverSeed?: string;
  crashPoint: number;
  createdAt: number;
  bettingOpensAt: number;
  bettingClosesAt: number;
  playingStartsAt: number;
  playingEndsAt: number;
  postEndsAt: number;
  last10: number[];
  beePlan: PersistedBeeSegment[];
  beePlanTotalMs: number;
  nonce: number;
  serverSeedHash: string;
  revealedAt?: number;
}

export interface PersistedReveal {
  roundId: string;
  nonce: number;
  serverSeed: string;
  serverSeedHash: string;
  crashX: number;
  revealedAt: number;
}

export interface PersistedState {
  activeRoundId: string | null;
  lastCompletedRoundId: string | null;
  nonce: number;
  last10: number[];
  updatedAt: number;
}

export interface RoundEvent {
  id: string;
  type:
    | "round_created"
    | "round_betting_opened"
    | "round_started"
    | "round_crashed"
    | "round_completed"
    | "round_revealed"
    | "cashout";
  roundId: string;
  at: number;
  payload?: Record<string, unknown>;
}

export interface PersistenceAdapter {
  init(): Promise<void>;

  getState(): Promise<PersistedState>;
  saveState(state: PersistedState): Promise<void>;

  saveRound(round: PersistedRound): Promise<void>;
  updateRound(roundId: string, patch: Partial<PersistedRound>): Promise<PersistedRound | null>;
  getRound(roundId: string): Promise<PersistedRound | null>;
  getRecentRounds(limit: number): Promise<PersistedRound[]>;

  saveReveal(reveal: PersistedReveal): Promise<void>;
  getReveal(roundId: string): Promise<PersistedReveal | null>;
  getRecentReveals(limit: number): Promise<PersistedReveal[]>;

  appendEvent(event: RoundEvent): Promise<void>;
}
