import express from "express";
import cors from "cors";
import { createHash, randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { RoundEngine, type PlayerLike } from "./roundEngine";
import { createPersistence, getPersistence } from "./storage/persistence";
import {
  walletBalance,
  walletDebit,
  walletCredit,
  walletRollback,
  operatorCreateSession,
  operatorGetSession,
  getAllWalletAccounts,
  getAllWalletTransactions,
  getAllOperatorSessions,
} from "./operatorWallet";
import { createLaunchToken, verifyLaunchToken } from "./launchToken";
import { verifyProvablyFair } from "./provablyFair";
import {
  signOperatorPayload,
  verifyOperatorPayloadSignature,
  verifyPayloadSignature,
} from "./signature";
import {
  appendJournalEntry,
  getJournalEntries,
} from "./services/transactionJournal";
import { appendAuditEntry, getAuditEntries } from "./services/auditTrail";
import { dispatchWebhook } from "./services/webhookDispatcher";
import { guardTransaction } from "./services/transactionGuard";
import {
  acquireRoundLock,
  releaseRoundLock,
  getAllRoundLocks,
} from "./services/roundLock";

const app = express();
app.use(cors());
app.use(express.json());
function loadLocalEnvFile(filePath = path.resolve(process.cwd(), ".env")) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex <= 0) continue;

    const key = trimmed.slice(0, equalsIndex).trim();
    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    const value = rawValue.replace(/^['"]|['"]$/g, "");

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadLocalEnvFile();


const PORT = 8080;
const IS_PROD = process.env.NODE_ENV === "production";
const ENABLE_DEBUG_ROUTES =
  !IS_PROD && process.env.ENABLE_DEBUG_ROUTES !== "false";
const LAUNCH_TOKEN_SECRET =
  process.env.LAUNCH_TOKEN_SECRET || "dev-launch-token-secret-change-me";
const OPERATOR_SHARED_SECRET =
  process.env.OPERATOR_SHARED_SECRET || "dev-operator-shared-secret-change-me";
const CALLBACK_URL = String(process.env.OPERATOR_CALLBACK_URL ?? "").trim();
const CALLBACK_SECRET = String(
  process.env.OPERATOR_CALLBACK_SECRET ?? OPERATOR_SHARED_SECRET,
).trim();

const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "admin@esnafcasino.com").trim().toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "admin123");
const ADMIN_TOKENS = new Map<string, { email: string; createdAt: string; lastSeenAt: string }>();

function parseCookies(cookieHeader: string | undefined) {
  const out: Record<string, string> = {};
  String(cookieHeader || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((part) => {
      const eq = part.indexOf("=");
      if (eq === -1) return;
      const key = decodeURIComponent(part.slice(0, eq).trim());
      const value = decodeURIComponent(part.slice(eq + 1).trim());
      out[key] = value;
    });
  return out;
}

function getAdminToken(req: express.Request) {
  const auth = String(req.header("authorization") ?? "").trim();
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }

  const headerToken = String(req.header("x-admin-token") ?? "").trim();
  if (headerToken) return headerToken;

  const cookies = parseCookies(req.header("cookie"));
  return String(cookies.admin_token ?? "").trim();
}


const PROVIDER_INFO = {
  name: "bee-provider",
  displayName: "Bee Crash Provider",
  version: "0.1.0-demo",
  game: "bee-crash",
};

type ApiRequest = express.Request & {
  requestId?: string;
};

type ErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "ROUND_BUSY"
  | "INTERNAL_ERROR"
  | "MISSING_PLAYER_ID"
  | "MISSING_TOKEN"
  | "MISSING_ROUND_ID"
  | "MISSING_IDEMPOTENCY_KEY"
  | "MISSING_ORIGINAL_IDEMPOTENCY_KEY"
  | "MISSING_ROLLBACK_IDEMPOTENCY_KEY"
  | "INVALID_AMOUNT"
  | "INVALID_LIMIT"
  | "INVALID_LAUNCH_TOKEN"
  | "SESSION_NOT_FOUND"
  | "SESSION_PLAYER_MISMATCH"
  | "INVALID_OPERATOR_SIGNATURE"
  | "INVALID_WEBHOOK_SIGNATURE"
  | "OPERATOR_TIMESTAMP_OUT_OF_RANGE"
  | "BETTING_CLOSED"
  | "BET_LIMIT_EXCEEDED"
  | "BET_ALREADY_EXISTS"
  | "INSUFFICIENT_FUNDS"
  | "ROUND_NOT_PLAYING"
  | "ROUND_MISMATCH"
  | "NO_BET_FOR_ROUND"
  | "ALREADY_CASHED"
  | "IDEMPOTENCY_KEY_MISMATCH"
  | "DUPLICATE_TRANSACTION"
  | "ROLLBACK_BUSY"
  | "ORIGINAL_TX_NOT_FOUND"
  | "ROLLBACK_WOULD_OVERDRAW"
  | "CANNOT_ROLLBACK_ROLLBACK"
  | "WALLET_CREDIT_FAILED"
  | "REVEAL_NOT_FOUND";

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  BAD_REQUEST: "Bad request.",
  UNAUTHORIZED: "Unauthorized request.",
  FORBIDDEN: "Forbidden request.",
  NOT_FOUND: "Requested resource was not found.",
  CONFLICT: "Request conflicts with current state.",
  ROUND_BUSY: "Round is currently busy.",
  INTERNAL_ERROR: "Internal server error.",
  MISSING_PLAYER_ID: "playerId is required.",
  MISSING_TOKEN: "Launch token is required.",
  MISSING_ROUND_ID: "roundId is required.",
  MISSING_IDEMPOTENCY_KEY: "idempotencyKey is required.",
  MISSING_ORIGINAL_IDEMPOTENCY_KEY: "originalIdempotencyKey is required.",
  MISSING_ROLLBACK_IDEMPOTENCY_KEY: "rollbackIdempotencyKey is required.",
  INVALID_AMOUNT: "Amount must be a positive number.",
  INVALID_LIMIT: "Requested limit is invalid.",
  INVALID_LAUNCH_TOKEN: "Launch token is invalid.",
  SESSION_NOT_FOUND: "Session not found.",
  SESSION_PLAYER_MISMATCH: "Session does not belong to the resolved player.",
  INVALID_OPERATOR_SIGNATURE: "Operator request signature is invalid.",
  INVALID_WEBHOOK_SIGNATURE: "Webhook signature is invalid.",
  OPERATOR_TIMESTAMP_OUT_OF_RANGE:
    "Request timestamp is outside the allowed range.",
  BETTING_CLOSED: "Betting is not open for the active round.",
  BET_LIMIT_EXCEEDED: "Bet amount is outside allowed limits.",
  BET_ALREADY_EXISTS: "Player already has a bet for this round.",
  INSUFFICIENT_FUNDS: "Player has insufficient funds.",
  ROUND_NOT_PLAYING: "Round is not currently in playing state.",
  ROUND_MISMATCH: "Requested round does not match the active round.",
  NO_BET_FOR_ROUND:
    "Player does not have an active bet for the requested round.",
  ALREADY_CASHED: "Player has already cashed out for this round.",
  IDEMPOTENCY_KEY_MISMATCH:
    "Provided idempotency key does not match the expected key.",
  DUPLICATE_TRANSACTION: "Duplicate transaction detected.",
  ROLLBACK_BUSY: "Rollback is currently locked by another request.",
  ORIGINAL_TX_NOT_FOUND: "Original transaction was not found.",
  ROLLBACK_WOULD_OVERDRAW: "Rollback would overdraw the wallet balance.",
  CANNOT_ROLLBACK_ROLLBACK: "Rollback transactions cannot be rolled back.",
  WALLET_CREDIT_FAILED: "Wallet credit operation failed.",
  REVEAL_NOT_FOUND: "Provably fair reveal was not found.",
};

function requestIp(req: express.Request) {
  return String(req.ip || req.socket.remoteAddress || "");
}

function getRequestId(req: express.Request) {
  return (req as ApiRequest).requestId ?? "unknown-request";
}

function ok<T>(
  req: express.Request,
  res: express.Response,
  data: T,
  status = 200,
) {
  return res.status(status).json({
    ok: true,
    requestId: getRequestId(req),
    data,
  });
}

function fail(
  req: express.Request,
  res: express.Response,
  status: number,
  errorCode: ErrorCode,
  details?: Record<string, unknown>,
) {
  return res.status(status).json({
    ok: false,
    requestId: getRequestId(req),
    errorCode,
    message: ERROR_MESSAGES[errorCode],
    ...(details ? { details } : {}),
  });
}

function parseLimit(input: unknown, fallback: number, min = 1, max = 1000) {
  const raw = Number(input);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

function mapLaunchTokenError(error: string): ErrorCode {
  switch (error) {
    case "invalid_token_format":
    case "invalid_token_signature":
    case "invalid_token_payload":
    case "token_expired":
      return "INVALID_LAUNCH_TOKEN";
    default:
      return "UNAUTHORIZED";
  }
}

function mapSignatureError(
  error: string,
  kind: "operator" | "webhook",
): ErrorCode {
  if (error === "timestamp_out_of_range") {
    return "OPERATOR_TIMESTAMP_OUT_OF_RANGE";
  }

  if (kind === "operator") {
    return "INVALID_OPERATOR_SIGNATURE";
  }

  return "INVALID_WEBHOOK_SIGNATURE";
}

function mapWalletError(error: string): ErrorCode {
  switch (error) {
    case "insufficient_funds":
      return "INSUFFICIENT_FUNDS";
    case "original_tx_not_found":
      return "ORIGINAL_TX_NOT_FOUND";
    case "rollback_would_overdraw":
      return "ROLLBACK_WOULD_OVERDRAW";
    case "cannot_rollback_rollback":
      return "CANNOT_ROLLBACK_ROLLBACK";
    default:
      return "BAD_REQUEST";
  }
}

function mapDuplicateError(error: unknown): ErrorCode {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.toLowerCase().includes("duplicate")) {
    return "DUPLICATE_TRANSACTION";
  }
  return "CONFLICT";
}

function findTransactionById(id: string) {
  const walletTx =
    getAllWalletTransactions().find(
      (tx) => tx.id === id || tx.idempotencyKey === id,
    ) ?? null;

  const relatedKeys = new Set<string>([id]);
  if (walletTx?.id) relatedKeys.add(walletTx.id);
  if (walletTx?.idempotencyKey) relatedKeys.add(walletTx.idempotencyKey);

  const journalEntries = getJournalEntries().filter((entry) => {
    const entryTxId = entry.transactionId;
    const metaTxId =
      typeof entry.meta?.txId === "string" ? entry.meta.txId : undefined;

    return (
      (entryTxId ? relatedKeys.has(entryTxId) : false) ||
      (metaTxId ? relatedKeys.has(metaTxId) : false)
    );
  });

  const auditEntries = getAuditEntries().filter((entry) => {
    const entryTxId = entry.transactionId;
    const detailsTxId =
      typeof entry.details?.txId === "string" ? entry.details.txId : undefined;

    return (
      (entryTxId ? relatedKeys.has(entryTxId) : false) ||
      (detailsTxId ? relatedKeys.has(detailsTxId) : false)
    );
  });

  return {
    walletTx,
    journalEntries,
    auditEntries,
  };
}

app.use((req, _res, next) => {
  (req as ApiRequest).requestId = randomUUID();

  const bodyPlayerId = (req.body as { playerId?: unknown } | undefined)
    ?.playerId;
  const queryPlayerId = (req.query as { playerId?: unknown } | undefined)
    ?.playerId;
  const playerId =
    typeof bodyPlayerId === "string" ? bodyPlayerId : queryPlayerId;

  if (typeof playerId === "string" && playerId.trim()) {
    touchActivePlayer(playerId, req);
  }

  next();
});

function verifyOperatorRequest(
  req: express.Request,
  res: express.Response,
  payload: unknown,
) {
  if (!IS_PROD) return true;

  const timestamp = String(req.header("x-operator-timestamp") ?? "");
  const signature = String(req.header("x-operator-signature") ?? "");
  const verified = verifyOperatorPayloadSignature({
    payload,
    timestamp,
    signature,
    secret: OPERATOR_SHARED_SECRET,
  });

  appendAuditEntry({
    action: "SIGNATURE_CHECK",
    actor: "OPERATOR",
    result: verified.ok ? "SUCCESS" : "FAILED",
    endpoint: req.path,
    ip: requestIp(req),
    details: verified.ok
      ? { mode: "operator_request", requestId: getRequestId(req) }
      : { error: verified.error, requestId: getRequestId(req) },
  });

  appendJournalEntry({
    type: verified.ok ? "SIGNATURE_VERIFIED" : "SIGNATURE_REJECTED",
    status: verified.ok ? "SUCCESS" : "FAILED",
    source: "OPERATOR",
    message: verified.ok
      ? `Operator signature verified for ${req.path}`
      : `Operator signature rejected for ${req.path}`,
    meta: verified.ok
      ? { path: req.path, requestId: getRequestId(req) }
      : { path: req.path, error: verified.error, requestId: getRequestId(req) },
  });

  if (!verified.ok) {
    return fail(req, res, 401, mapSignatureError(verified.error, "operator"), {
      reason: verified.error,
    });
  }

  return true;
}

async function emitGameWebhook(
  event: "BET_ACCEPTED" | "WIN_SETTLED" | "ROUND_COMPLETED" | "REFUND_ISSUED",
  input: {
    playerId: string;
    sessionId?: string;
    roundId?: string;
    transactionId: string;
    amount?: number;
    currency?: string;
    meta?: Record<string, unknown>;
  },
) {
  if (!CALLBACK_URL || !CALLBACK_SECRET) {
    return { ok: false as const, skipped: true as const };
  }

  return dispatchWebhook(CALLBACK_URL, CALLBACK_SECRET, {
    event,
    playerId: input.playerId,
    sessionId: input.sessionId ?? `local-session:${input.playerId}`,
    roundId: input.roundId,
    transactionId: input.transactionId,
    amount: input.amount,
    currency: input.currency,
    timestamp: new Date().toISOString(),
    meta: input.meta,
  });
}

const LIMITS = {
  minBet: 1,
  maxBet: 5000,
  maxWin: 1_000_000,
};

const HOUSE_EDGE = 0.05;
const PREP_SECONDS = 10;
const BETTING_SECONDS = 10;
const POST_SECONDS = 2;

const FLOWER_COUNT = 3;
const START_DELAY_MS = 1600;
const ON_FLOWER_MIN_MS = 10_000;
const ON_FLOWER_MAX_MS = 18_000;
const FLY_MIN_MS = 1200;
const FLY_MAX_MS = 2200;
const P_CHANGE_FLOWER = 0.18;
const MAX_CRASH_X = 1000;
const X_SPEED_STEPS = [
  { untilX: 4, slopePerSec: 0.09 },
  { untilX: 10, slopePerSec: 0.175 },
  { untilX: 20, slopePerSec: 0.35 },
  { untilX: 50, slopePerSec: 0.8 },
  { untilX: 100, slopePerSec: 1.8 },
  { untilX: MAX_CRASH_X, slopePerSec: 4.5 },
];

type Player = {
  id: string;
  balance: number;
  hasBet: boolean;
  betAmount: number;
  betRoundId: string | null;
  cashed: boolean;
  cashoutAtX: number | null;
  lastWin: number | null;
};

let engine: RoundEngine;
type RoundState = ReturnType<RoundEngine["getState"]>;
let state!: RoundState;
let lastCompletedRoundId: string | null = null;
let tickInterval: NodeJS.Timeout | null = null;

const players = new Map<string, Player>();

const ACTIVE_PLAYER_WINDOW_MS = 30_000;

type ActivePlayerRecord = {
  playerId: string;
  lastSeenAt: number;
  lastSeenIso: string;
  lastEndpoint?: string;
  lastIp?: string;
  sessionId?: string;
  operatorId?: string;
  currency?: string;
};

const activePlayerRecords = new Map<string, ActivePlayerRecord>();

function touchActivePlayer(
  playerIdRaw: unknown,
  req?: express.Request,
  extra?: Partial<
    Pick<ActivePlayerRecord, "sessionId" | "operatorId" | "currency">
  >,
) {
  const playerId = String(playerIdRaw ?? "").trim();
  if (!playerId) return;

  const now = Date.now();
  const previous = activePlayerRecords.get(playerId);

  activePlayerRecords.set(playerId, {
    playerId,
    lastSeenAt: now,
    lastSeenIso: new Date(now).toISOString(),
    lastEndpoint: req?.path ?? previous?.lastEndpoint,
    lastIp: req ? requestIp(req) : previous?.lastIp,
    sessionId: extra?.sessionId ?? previous?.sessionId,
    operatorId: extra?.operatorId ?? previous?.operatorId,
    currency: extra?.currency ?? previous?.currency,
  });
}

function getActivePlayerRecords(now = Date.now()) {
  const all = Array.from(activePlayerRecords.values())
    .map((record) => ({
      ...record,
      ageMs: now - record.lastSeenAt,
      active: now - record.lastSeenAt <= ACTIVE_PLAYER_WINDOW_MS,
    }))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt);

  return {
    windowMs: ACTIVE_PLAYER_WINDOW_MS,
    activeCount: all.filter((record) => record.active).length,
    totalSeenCount: all.length,
    activePlayers: all.filter((record) => record.active),
    recentlySeenPlayers: all,
  };
}

function tick(now: number) {
  if (!engine) return;

  const beforeRoundId = state.roundId;
  const beforeStatus = state.status;

  engine.tick(now, players as unknown as Map<string, PlayerLike>);
  state = engine.getState();

  if (
    beforeStatus === "playing" &&
    state.status === "post" &&
    lastCompletedRoundId !== beforeRoundId
  ) {
    lastCompletedRoundId = beforeRoundId;
    appendJournalEntry({
      type: "AUDIT_EVENT",
      status: "SUCCESS",
      source: "GAME",
      roundId: beforeRoundId,
      message: `Round completed at ${state.crashX.toFixed(2)}x`,
      meta: { crashX: state.crashX, houseEdge: HOUSE_EDGE },
    });

    void getPersistence().appendEvent({
      id: randomUUID(),
      type: "round_completed",
      roundId: beforeRoundId,
      at: Date.now(),
      payload: { crashX: state.crashX, houseEdge: HOUSE_EDGE },
    });
  }
}

function computeCurrentX(now = Date.now()) {
  return engine.computeCurrentX(now);
}

function getBeeState(now: number) {
  return engine.getBeeState(now);
}

function getOrCreatePlayer(playerIdRaw: string): Player {
  const id =
    playerIdRaw && String(playerIdRaw).trim()
      ? String(playerIdRaw).trim()
      : randomUUID();

  let p = players.get(id);

  if (!p) {
    p = {
      id,
      balance: walletBalance(id),
      hasBet: false,
      betAmount: 0,
      betRoundId: null,
      cashed: false,
      cashoutAtX: null,
      lastWin: null,
    };
    players.set(id, p);
  } else {
    p.balance = walletBalance(id);
  }

  return p;
}

function buildLiveRoundSnapshot(now = Date.now()) {
  tick(now);
  const currentX = state.status === "playing" ? computeCurrentX(now) : 1.0;
  const bee = state.status === "playing" ? getBeeState(now) : null;

  return {
    serverNow: now,
    roundId: state.roundId,
    status: state.status,
    phase: state.status === "post" ? "crashed" : state.status,
    currentX,
    crashX: state.crashX,
    crashPoint: state.status === "post" ? state.crashX : null,
    bettingOpensAt: state.bettingOpensAt,
    bettingClosesAt: state.bettingClosesAt,
    playingStartsAt: state.playingStartsAt,
    playingEndsAt: state.playingEndsAt,
    postEndsAt: state.postEndsAt,
    last10: state.last10,
    fair: {
      nonce: state.nonce,
      serverSeedHash: state.serverSeedHash,
    },
    bee: bee
      ? {
          phase: bee.beePhase,
          fromIndex: bee.beeFromIndex,
          toIndex: bee.beeToIndex,
          collectingOn: bee.collectingOn,
          collectMsTotal: bee.collectMsTotal,
          phaseStartsAt: bee.phaseStartsAt,
          phaseEndsAt: bee.phaseEndsAt,
        }
      : null,
  };
}

function buildPlayerSnapshot() {
  const activeInfo = getActivePlayerRecords();
  const livePlayers = Array.from(players.values()).map((player) => {
    const activeRecord = activePlayerRecords.get(player.id);
    const ageMs = activeRecord ? Date.now() - activeRecord.lastSeenAt : null;

    return {
      id: player.id,
      balance: player.balance,
      hasBet: player.hasBet,
      betAmount: player.betAmount,
      betRoundId: player.betRoundId,
      cashed: player.cashed,
      cashoutAtX: player.cashoutAtX,
      lastWin: player.lastWin,
      active:
        typeof ageMs === "number" ? ageMs <= ACTIVE_PLAYER_WINDOW_MS : false,
      lastSeenAt: activeRecord?.lastSeenAt ?? null,
      lastSeenIso: activeRecord?.lastSeenIso ?? null,
      lastEndpoint: activeRecord?.lastEndpoint ?? null,
      lastIp: activeRecord?.lastIp ?? null,
      ageMs,
    };
  });

  return {
    activeWindowMs: ACTIVE_PLAYER_WINDOW_MS,
    activeCount: activeInfo.activeCount,
    totalSeenCount: activeInfo.totalSeenCount,
    activePlayers: activeInfo.activePlayers,
    recentlySeenPlayers: activeInfo.recentlySeenPlayers,
    livePlayers,
    walletAccounts: getAllWalletAccounts(),
    walletTransactions: getAllWalletTransactions(),
    operatorSessions: getAllOperatorSessions(),
  };
}


type CasinoUser = {
  userId: string;
  loginId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  birthDate?: string;
  gender?: string;
  country?: string;
  address?: string;
  passwordHash: string;
  role: "user" | "admin";
  status: "active" | "pending" | "banned";
  emailVerified: boolean;
  currency: string;
  createdAt: string;
  lastLoginAt: string | null;
};

type CasinoSession = {
  sessionId: string;
  userId: string;
  loginId: string;
  email: string;
  role: string;
  createdAt: string;
  lastSeenAt: string;
};

type CasinoWithdrawal = {
  withdrawalId: string;
  userId: string;
  loginId?: string;
  email: string;
  method: string;
  target: string;
  amount: number;
  currency: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectReason?: string;
  walletTxId?: string;
  balanceAfter?: number;
};

type CasinoDeposit = {
  depositId: string;
  userId: string;
  loginId?: string;
  email: string;
  method: string;
  amount: number;
  currency: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
};

const SERVER_DATA_DIR = fs.existsSync(path.resolve(process.cwd(), "server"))
  ? path.resolve(process.cwd(), "server", "data")
  : path.resolve(process.cwd(), "data");

const CASINO_USERS_FILE = path.join(SERVER_DATA_DIR, "casino-users.json");
const CASINO_SESSIONS_FILE = path.join(SERVER_DATA_DIR, "casino-sessions.json");
const CASINO_WITHDRAWALS_FILE = path.join(
  SERVER_DATA_DIR,
  "casino-withdrawals.json",
);
const CASINO_DEPOSITS_FILE = path.join(SERVER_DATA_DIR, "casino-deposits.json");

function ensureCasinoDataDir() {
  fs.mkdirSync(SERVER_DATA_DIR, { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    ensureCasinoDataDir();
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2));
      return fallback;
    }

    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(`Failed to read JSON file: ${filePath}`, error);
    return fallback;
  }
}

function writeJsonFile<T>(filePath: string, value: T) {
  ensureCasinoDataDir();
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function casinoId(prefix: string) {
  return `${prefix}_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

function normalizeEmail(email: unknown) {
  return String(email ?? "").trim().toLowerCase();
}

function hashPassword(password: unknown) {
  return createHash("sha256").update(String(password ?? "")).digest("hex");
}

function publicCasinoUser(user: CasinoUser) {
  const balance = walletBalance(user.userId);
  return {
    userId: user.userId,
    loginId: user.loginId,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone ?? "",
    birthDate: user.birthDate ?? "",
    gender: user.gender ?? "",
    country: user.country ?? "",
    address: user.address ?? "",
    role: user.role,
    status: user.status,
    emailVerified: user.emailVerified,
    balance,
    currency: user.currency,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

function readCasinoUsers() {
  return readJsonFile<CasinoUser[]>(CASINO_USERS_FILE, []);
}

function writeCasinoUsers(users: CasinoUser[]) {
  writeJsonFile(CASINO_USERS_FILE, users);
}

function readCasinoSessions() {
  return readJsonFile<CasinoSession[]>(CASINO_SESSIONS_FILE, []);
}

function writeCasinoSessions(sessions: CasinoSession[]) {
  writeJsonFile(CASINO_SESSIONS_FILE, sessions);
}

function readCasinoWithdrawals() {
  return readJsonFile<CasinoWithdrawal[]>(CASINO_WITHDRAWALS_FILE, []);
}

function writeCasinoWithdrawals(withdrawals: CasinoWithdrawal[]) {
  writeJsonFile(CASINO_WITHDRAWALS_FILE, withdrawals);
}

function readCasinoDeposits() {
  return readJsonFile<CasinoDeposit[]>(CASINO_DEPOSITS_FILE, []);
}

function writeCasinoDeposits(deposits: CasinoDeposit[]) {
  writeJsonFile(CASINO_DEPOSITS_FILE, deposits);
}

function getCasinoUserBySession(req: express.Request) {
  const auth = String(req.header("authorization") ?? "");
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : "";
  const sessionId =
    bearer || String(req.header("x-casino-session") ?? req.query.sessionId ?? "").trim();

  if (!sessionId) return null;

  const sessions = readCasinoSessions();
  const session = sessions.find((item) => item.sessionId === sessionId);
  if (!session) return null;

  session.lastSeenAt = new Date().toISOString();
  writeCasinoSessions(sessions);

  const user = readCasinoUsers().find((item) => item.userId === session.userId);
  return user ?? null;
}

function requireCasinoAdmin(req: express.Request, res: express.Response) {
  const token = getAdminToken(req);
  const session = token ? ADMIN_TOKENS.get(token) : null;

  if (session) {
    session.lastSeenAt = new Date().toISOString();
    return true;
  }

  fail(req, res, 401, "UNAUTHORIZED");
  return false;
}

function buildRoundRiskSnapshot() {
  const currentRoundId = state.roundId;
  const liveRoundPlayers = Array.from(players.values()).filter(
    (player) => player.betRoundId === currentRoundId && player.hasBet,
  );

  const currentX = state.status === "playing" ? computeCurrentX(Date.now()) : 1;
  const totalBet = liveRoundPlayers.reduce(
    (sum, player) => sum + Number(player.betAmount || 0),
    0,
  );
  const totalPayout = liveRoundPlayers.reduce(
    (sum, player) => sum + Number(player.lastWin || 0),
    0,
  );
  const openExposure = liveRoundPlayers
    .filter((player) => !player.cashed)
    .reduce((sum, player) => sum + Number(player.betAmount || 0) * currentX, 0);

  return {
    playerCount: liveRoundPlayers.length,
    activePlayerCount: getActivePlayerRecords().activeCount,
    totalBet,
    totalPayout,
    openExposure,
    houseProfit: totalBet - totalPayout,
    houseProfitIfRoundStoppedNow: totalBet - totalPayout - openExposure,
  };
}

function buildAdminLivePlayers() {
  const currentRoundId = state.roundId;
  return Array.from(players.values())
    .filter((player) => player.betRoundId === currentRoundId && player.hasBet)
    .map((player) => {
      const activeRecord = activePlayerRecords.get(player.id);
      const ageMs = activeRecord ? Date.now() - activeRecord.lastSeenAt : null;
      return {
        playerId: player.id,
        betAmount: player.betAmount,
        cashed: player.cashed,
        cashoutAtX: player.cashoutAtX,
        payout: player.lastWin ?? 0,
        balance: walletBalance(player.id),
        active:
          typeof ageMs === "number" ? ageMs <= ACTIVE_PLAYER_WINDOW_MS : false,
        lastIp: activeRecord?.lastIp ?? "-",
        lastEndpoint: activeRecord?.lastEndpoint ?? "-",
        ageMs,
      };
    });
}

function buildRoundSummary(roundId: string, crashX: number, nonce?: number) {
  const journalEntries = getJournalEntries().filter(
    (entry) => entry.roundId === roundId,
  );
  const bets = journalEntries.filter((entry) => entry.type === "BET_PLACED");
  const cashouts = journalEntries.filter((entry) => entry.type === "WIN_SETTLED");
  const totalBet = bets.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const totalPayout = cashouts.reduce(
    (sum, entry) => sum + Number(entry.amount || 0),
    0,
  );

  return {
    roundId,
    nonce: nonce ?? null,
    crashX,
    betCount: bets.length,
    cashoutCount: cashouts.length,
    totalBet,
    totalPayout,
    houseProfit: totalBet - totalPayout,
  };
}


app.post("/api/casino/register", (req, res) => {
  const body = req.body ?? {};
  const email = normalizeEmail(body.email);
  const password = String(body.password ?? "");
  const firstName = String(body.firstName ?? "").trim();
  const lastName = String(body.lastName ?? "").trim();

  if (!email || !password || !firstName || !lastName) {
    return fail(req, res, 400, "BAD_REQUEST", {
      required: ["firstName", "lastName", "email", "password"],
    });
  }

  const users = readCasinoUsers();
  const existingUser = users.find((user) => user.email === email);
  if (existingUser) {
    return fail(req, res, 409, "CONFLICT", { field: "email" });
  }

  const user: CasinoUser = {
    userId: casinoId("usr"),
    loginId: casinoId("login"),
    firstName,
    lastName,
    email,
    phone: String(body.phone ?? "").trim(),
    birthDate: String(body.birthDate ?? "").trim(),
    gender: String(body.gender ?? "").trim(),
    country: String(body.country ?? "").trim(),
    address: String(body.address ?? "").trim(),
    passwordHash: hashPassword(password),
    role: "user",
    status: "active",
    emailVerified: true,
    currency: String(body.currency ?? "EUR").trim() || "EUR",
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };

  users.push(user);
  writeCasinoUsers(users);

  // New casino accounts always start with 0 balance.
  // Any balance increase must come from admin-approved deposits or manual credit.
  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: user.userId,
    currency: user.currency,
    message: "Casino user registered on backend",
    meta: { email: user.email, requestId: getRequestId(req) },
  });

  return ok(req, res, { user: publicCasinoUser(user) }, 201);
});

app.post("/api/casino/login", (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const passwordHash = hashPassword(req.body?.password);
  const users = readCasinoUsers();
  const user = users.find(
    (item) => item.email === email && item.passwordHash === passwordHash,
  );

  if (!user) return fail(req, res, 401, "UNAUTHORIZED");
  if (user.status !== "active") {
    return fail(req, res, 403, "FORBIDDEN", { status: user.status });
  }

  user.lastLoginAt = new Date().toISOString();
  writeCasinoUsers(users);

  const session: CasinoSession = {
    sessionId: casinoId("sess"),
    userId: user.userId,
    loginId: user.loginId,
    email: user.email,
    role: user.role,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };

  const sessions = readCasinoSessions();
  sessions.push(session);
  writeCasinoSessions(sessions.slice(-1000));

  touchActivePlayer(user.userId, req, {
    sessionId: session.sessionId,
    operatorId: "bee-casino-demo",
    currency: user.currency,
  });

  return ok(req, res, { session, user: publicCasinoUser(user) });
});

app.get("/api/casino/me", (req, res) => {
  const user = getCasinoUserBySession(req);
  if (!user) return fail(req, res, 401, "UNAUTHORIZED");

  touchActivePlayer(user.userId, req, { currency: user.currency });
  return ok(req, res, { user: publicCasinoUser(user) });
});


app.post("/api/casino/deposits", (req, res) => {
  const user = getCasinoUserBySession(req);
  if (!user) return fail(req, res, 401, "UNAUTHORIZED");

  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(req, res, 400, "INVALID_AMOUNT", { amount: req.body?.amount });
  }

  const deposit: CasinoDeposit = {
    depositId: casinoId("dep"),
    userId: user.userId,
    loginId: user.loginId,
    email: user.email,
    method: String(req.body?.method ?? "manual").trim() || "manual",
    amount,
    currency: user.currency,
    status: "pending",
    createdAt: new Date().toISOString(),
  };

  const deposits = readCasinoDeposits();
  deposits.push(deposit);
  writeCasinoDeposits(deposits);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: user.userId,
    amount,
    currency: user.currency,
    transactionId: deposit.depositId,
    message: "Casino deposit request created",
    meta: { method: deposit.method, requestId: getRequestId(req) },
  });

  return ok(req, res, { deposit }, 201);
});

app.post("/api/casino/withdrawals", (req, res) => {
  const user = getCasinoUserBySession(req);
  if (!user) return fail(req, res, 401, "UNAUTHORIZED");

  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(req, res, 400, "INVALID_AMOUNT", { amount: req.body?.amount });
  }

  const target = String(req.body?.target ?? "").trim();
  if (!target) {
    return fail(req, res, 400, "BAD_REQUEST", { field: "target", message: "Target is required." });
  }

  const withdrawalId = casinoId("wd");
  const reserveIdem = `casino-withdrawal-reserve:${withdrawalId}`;
  const reserve = walletDebit(user.userId, amount, reserveIdem);
  if (!reserve.ok) {
    return fail(req, res, 400, mapWalletError(reserve.error), {
      balance: reserve.balance,
      amount,
      playerId: user.userId,
    });
  }

  const withdrawal: CasinoWithdrawal = {
    withdrawalId,
    userId: user.userId,
    loginId: user.loginId,
    email: user.email,
    method: String(req.body?.method ?? "manual").trim() || "manual",
    target,
    amount,
    currency: user.currency,
    status: "pending",
    createdAt: new Date().toISOString(),
    walletTxId: reserve.tx.id,
    balanceAfter: reserve.balance,
  };

  const withdrawals = readCasinoWithdrawals();
  withdrawals.push(withdrawal);
  writeCasinoWithdrawals(withdrawals);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: user.userId,
    amount: -amount,
    currency: user.currency,
    transactionId: withdrawal.withdrawalId,
    message: "Casino withdrawal requested and wallet balance reserved",
    meta: { walletTxId: reserve.tx.id, requestId: getRequestId(req) },
  });

  return ok(req, res, { withdrawal, balance: reserve.balance, txId: reserve.tx.id }, 201);
});

app.post("/api/admin/login", (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");

  if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
    return fail(req, res, 401, "UNAUTHORIZED");
  }

  const token = randomUUID();
  const now = new Date().toISOString();

  ADMIN_TOKENS.set(token, {
    email,
    createdAt: now,
    lastSeenAt: now,
  });

  res.setHeader(
    "Set-Cookie",
    `admin_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 12}`,
  );

  return ok(req, res, {
    token,
    admin: {
      email,
      role: "admin",
      createdAt: now,
    },
  });
});

app.get("/api/admin/me", (req, res) => {
  const token = getAdminToken(req);
  const session = token ? ADMIN_TOKENS.get(token) : null;

  if (!session) return fail(req, res, 401, "UNAUTHORIZED");

  session.lastSeenAt = new Date().toISOString();

  return ok(req, res, {
    admin: {
      email: session.email,
      role: "admin",
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt,
    },
  });
});

app.post("/api/admin/logout", (req, res) => {
  const token = getAdminToken(req);
  if (token) ADMIN_TOKENS.delete(token);

  res.setHeader(
    "Set-Cookie",
    "admin_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
  );

  return ok(req, res, { loggedOut: true });
});

app.get("/api/admin/users", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;
  const users = readCasinoUsers().map(publicCasinoUser);
  return ok(req, res, { users, total: users.length });
});

app.post("/api/admin/users/:userId/manual-credit", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;

  const userId = String(req.params.userId ?? "").trim();
  const amount = Number(req.body?.amount);
  const reason = String(req.body?.reason ?? "").trim();
  const adminId = String(req.body?.adminId ?? "admin_owner_demo").trim() || "admin_owner_demo";

  if (!userId) return fail(req, res, 400, "BAD_REQUEST", { field: "userId" });
  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(req, res, 400, "BAD_REQUEST", { field: "amount" });
  }
  if (!reason) return fail(req, res, 400, "BAD_REQUEST", { field: "reason" });

  const users = readCasinoUsers();
  const user = users.find((item) => item.userId === userId);
  if (!user) return fail(req, res, 404, "NOT_FOUND", { userId });

  const referenceId = casinoId("manual");
  const credit = walletCredit(user.userId, amount, `casino-manual-credit:${referenceId}`);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: user.userId,
    amount,
    currency: user.currency,
    transactionId: referenceId,
    message: "Manual credit added by admin",
    meta: {
      adminId,
      reason,
      walletTxId: credit.tx.id,
      balanceAfter: credit.balance,
      requestId: getRequestId(req),
    },
  });

  return ok(req, res, {
    user: publicCasinoUser(user),
    amount,
    currency: user.currency,
    balance: credit.balance,
    txId: credit.tx.id,
    referenceId,
  });
});

app.get("/api/admin/withdrawals", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;
  const withdrawals = readCasinoWithdrawals()
    .slice()
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  return ok(req, res, { withdrawals, total: withdrawals.length });
});

app.post("/api/admin/withdrawals/:withdrawalId/approve", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;

  const withdrawalId = String(req.params.withdrawalId ?? "").trim();
  const withdrawals = readCasinoWithdrawals();
  const withdrawal = withdrawals.find((item) => item.withdrawalId === withdrawalId);

  if (!withdrawal) return fail(req, res, 404, "NOT_FOUND", { withdrawalId });
  if (withdrawal.status !== "pending") {
    return fail(req, res, 409, "CONFLICT", { status: withdrawal.status });
  }

  const balance = walletBalance(withdrawal.userId);

  withdrawal.status = "approved";
  withdrawal.approvedAt = new Date().toISOString();
  withdrawal.approvedBy = String(req.body?.adminId ?? "admin_owner_demo");
  withdrawal.balanceAfter = balance;
  writeCasinoWithdrawals(withdrawals);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: withdrawal.userId,
    amount: 0,
    currency: withdrawal.currency,
    transactionId: withdrawal.withdrawalId,
    message: "Withdrawal approved. Wallet was already reserved when request was created.",
    meta: { walletTxId: withdrawal.walletTxId, requestId: getRequestId(req) },
  });

  return ok(req, res, { withdrawal, balance, txId: withdrawal.walletTxId });
});

app.post("/api/admin/withdrawals/:withdrawalId/reject", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;

  const withdrawalId = String(req.params.withdrawalId ?? "").trim();
  const withdrawals = readCasinoWithdrawals();
  const withdrawal = withdrawals.find((item) => item.withdrawalId === withdrawalId);

  if (!withdrawal) return fail(req, res, 404, "NOT_FOUND", { withdrawalId });
  if (withdrawal.status !== "pending") {
    return fail(req, res, 409, "CONFLICT", { status: withdrawal.status });
  }

  const refundIdem = `casino-withdrawal-refund:${withdrawal.withdrawalId}`;
  const refund = walletCredit(withdrawal.userId, withdrawal.amount, refundIdem);

  withdrawal.status = "rejected";
  withdrawal.rejectedAt = new Date().toISOString();
  withdrawal.rejectedBy = String(req.body?.adminId ?? "admin_owner_demo");
  withdrawal.rejectReason = String(req.body?.reason ?? "No reason");
  withdrawal.balanceAfter = refund.balance;
  writeCasinoWithdrawals(withdrawals);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: withdrawal.userId,
    amount: withdrawal.amount,
    currency: withdrawal.currency,
    transactionId: withdrawal.withdrawalId,
    message: "Withdrawal rejected by admin and reserved wallet balance refunded",
    meta: { reason: withdrawal.rejectReason, walletTxId: refund.tx.id, requestId: getRequestId(req) },
  });

  return ok(req, res, { withdrawal, balance: refund.balance, txId: refund.tx.id });
});

app.get("/api/admin/deposits", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;
  const deposits = readCasinoDeposits()
    .slice()
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  return ok(req, res, { deposits, total: deposits.length });
});


app.post("/api/admin/deposits/:depositId/approve", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;

  const depositId = String(req.params.depositId ?? "").trim();
  const deposits = readCasinoDeposits();
  const deposit = deposits.find((item) => item.depositId === depositId);

  if (!deposit) return fail(req, res, 404, "NOT_FOUND", { depositId });
  if (deposit.status !== "pending") {
    return fail(req, res, 409, "CONFLICT", { status: deposit.status });
  }

  const idem = `casino-deposit-approve:${deposit.depositId}`;
  const credit = walletCredit(deposit.userId, deposit.amount, idem);

  deposit.status = "approved";
  (deposit as CasinoDeposit & { approvedAt?: string; approvedBy?: string; walletTxId?: string; balanceAfter?: number }).approvedAt = new Date().toISOString();
  (deposit as CasinoDeposit & { approvedAt?: string; approvedBy?: string; walletTxId?: string; balanceAfter?: number }).approvedBy = String(req.body?.adminId ?? "admin_owner_demo");
  (deposit as CasinoDeposit & { approvedAt?: string; approvedBy?: string; walletTxId?: string; balanceAfter?: number }).walletTxId = credit.tx.id;
  (deposit as CasinoDeposit & { approvedAt?: string; approvedBy?: string; walletTxId?: string; balanceAfter?: number }).balanceAfter = credit.balance;
  writeCasinoDeposits(deposits);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: deposit.userId,
    amount: deposit.amount,
    currency: deposit.currency,
    transactionId: deposit.depositId,
    message: "Deposit approved by admin and wallet credited",
    meta: { walletTxId: credit.tx.id, requestId: getRequestId(req) },
  });

  return ok(req, res, { deposit, balance: credit.balance, txId: credit.tx.id });
});

app.post("/api/admin/deposits/:depositId/reject", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;

  const depositId = String(req.params.depositId ?? "").trim();
  const deposits = readCasinoDeposits();
  const deposit = deposits.find((item) => item.depositId === depositId);

  if (!deposit) return fail(req, res, 404, "NOT_FOUND", { depositId });
  if (deposit.status !== "pending") {
    return fail(req, res, 409, "CONFLICT", { status: deposit.status });
  }

  deposit.status = "rejected";
  (deposit as CasinoDeposit & { rejectedAt?: string; rejectedBy?: string; rejectReason?: string }).rejectedAt = new Date().toISOString();
  (deposit as CasinoDeposit & { rejectedAt?: string; rejectedBy?: string; rejectReason?: string }).rejectedBy = String(req.body?.adminId ?? "admin_owner_demo");
  (deposit as CasinoDeposit & { rejectedAt?: string; rejectedBy?: string; rejectReason?: string }).rejectReason = String(req.body?.reason ?? "No reason");
  writeCasinoDeposits(deposits);

  appendJournalEntry({
    type: "AUDIT_EVENT",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: deposit.userId,
    amount: 0,
    currency: deposit.currency,
    transactionId: deposit.depositId,
    message: "Deposit rejected by admin",
    meta: { reason: (deposit as CasinoDeposit & { rejectReason?: string }).rejectReason, requestId: getRequestId(req) },
  });

  return ok(req, res, { deposit });
});

app.get("/api/admin/live-round", (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;
  const liveRound = buildLiveRoundSnapshot(Date.now());
  return ok(req, res, {
    liveRound,
    risk: buildRoundRiskSnapshot(),
    players: buildAdminLivePlayers(),
  });
});

app.get("/api/admin/recent-rounds", async (req, res) => {
  if (!requireCasinoAdmin(req, res)) return;
  const limit = parseLimit(req.query.limit, 15, 1, 100);
  const persistence = getPersistence();
  const recentReveals = await persistence.getRecentReveals(limit);
  const liveHistory = engine.getFairHistory(limit);

  const summaries = recentReveals.length
    ? recentReveals.map((item) =>
        buildRoundSummary(item.roundId, item.crashX, item.nonce),
      )
    : liveHistory.map((item) =>
        buildRoundSummary(item.roundId, item.crashX, item.nonce),
      );

  return ok(req, res, { rounds: summaries.slice(0, limit), limit });
});

app.get("/state", (req, res) => {
  const snapshot = buildLiveRoundSnapshot(Date.now());
  return ok(req, res, {
    serverNow: snapshot.serverNow,
    roundId: snapshot.roundId,
    state: snapshot.phase,
    currentX: snapshot.currentX,
    crashPoint: snapshot.crashPoint,
    fair: snapshot.fair,
  });
});

app.get("/api/fair/current", (req, res) => {
  tick(Date.now());
  return ok(req, res, { fair: engine.getFairCurrent() });
});

app.get("/api/fair/reveal", async (req, res) => {
  tick(Date.now());
  const roundId =
    typeof req.query.roundId === "string" ? req.query.roundId : undefined;

  let reveal = engine.getFairReveal(roundId ?? undefined);

  if (!reveal && roundId) {
    const persistedReveal = await getPersistence().getReveal(roundId);
    if (persistedReveal) {
      reveal = {
        roundId: persistedReveal.roundId,
        nonce: persistedReveal.nonce,
        serverSeed: persistedReveal.serverSeed,
        serverSeedHash: persistedReveal.serverSeedHash,
        crashX: persistedReveal.crashX,
        revealedAt: persistedReveal.revealedAt,
      };
    }
  }

  if (!reveal) {
    return fail(req, res, 404, "REVEAL_NOT_FOUND", {
      roundId: roundId ?? null,
    });
  }

  return ok(req, res, { reveal });
});

app.get("/api/fair/history", (req, res) => {
  tick(Date.now());
  const limit = parseLimit(req.query.limit, 10, 1, 100);
  return ok(req, res, { history: engine.getFairHistory(limit), limit });
});

app.post("/api/me", (req, res) => {
  const { playerId, launchToken } = req.body ?? {};

  let resolvedPlayerId = String(playerId ?? "").trim();
  let currency = "EUR";

  if (typeof launchToken === "string" && launchToken.trim()) {
    const verified = verifyLaunchToken(launchToken.trim(), LAUNCH_TOKEN_SECRET);

    if (!verified.ok) {
      appendAuditEntry({
        action: "TOKEN_VERIFIED",
        actor: "PLAYER",
        result: "FAILED",
        endpoint: req.path,
        ip: requestIp(req),
        details: { error: verified.error, requestId: getRequestId(req) },
      });

      return fail(req, res, 401, mapLaunchTokenError(verified.error), {
        reason: verified.error,
      });
    }

    const session =
      operatorGetSession(verified.payload.sessionId) ??
      operatorGetSession(launchToken.trim());

    resolvedPlayerId = verified.payload.playerId;
    currency = verified.payload.currency;

    if (session && session.playerId !== resolvedPlayerId) {
      appendAuditEntry({
        action: "TOKEN_VERIFIED",
        actor: "PLAYER",
        result: "FAILED",
        playerId: resolvedPlayerId,
        sessionId: verified.payload.sessionId,
        endpoint: req.path,
        ip: requestIp(req),
        details: {
          error: "session_player_mismatch",
          requestId: getRequestId(req),
        },
      });

      return fail(req, res, 401, "SESSION_PLAYER_MISMATCH", {
        sessionId: verified.payload.sessionId,
        playerId: resolvedPlayerId,
      });
    }

    appendJournalEntry({
      type: "SESSION_VALIDATED",
      status: "SUCCESS",
      source: "SYSTEM",
      playerId: resolvedPlayerId,
      sessionId: verified.payload.sessionId,
      currency,
      message: "Launch token verified in /api/me",
      meta: {
        operatorId: verified.payload.operatorId,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "TOKEN_VERIFIED",
      actor: "PLAYER",
      result: "SUCCESS",
      playerId: resolvedPlayerId,
      sessionId: verified.payload.sessionId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        operatorId: verified.payload.operatorId,
        currency,
        requestId: getRequestId(req),
      },
    });
  }

  const p = getOrCreatePlayer(resolvedPlayerId);
  touchActivePlayer(p.id, req, { currency });

  return ok(req, res, {
    playerId: p.id,
    balance: walletBalance(p.id),
    currency,
    limits: LIMITS,
  });
});

// Casino demo helper endpoint.
// Creates a provider session + launch token without requiring operator signature.
// This is used by public/casino/casino.html for the Esnaf Casino demo flow.
app.post("/api/launch/create", (req, res) => {
  const { userId, playerId, loginId, email, currency, operatorId, sessionId } =
    req.body ?? {};

  const id = String(userId ?? playerId ?? "").trim();
  const curr = String(currency ?? "EUR").trim() || "EUR";
  const opId =
    String(operatorId ?? "bee-casino-demo").trim() || "bee-casino-demo";

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  const session = operatorCreateSession({
    playerId: id,
    currency: curr,
    operatorId: opId,
    sessionId:
      typeof sessionId === "string" && sessionId.trim()
        ? sessionId.trim()
        : undefined,
  });

  touchActivePlayer(session.playerId, req, {
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
  });

  const launchPayload = {
    playerId: session.playerId,
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
    issuedAt: Date.now(),
  };

  const launchToken = createLaunchToken(launchPayload, LAUNCH_TOKEN_SECRET);

  appendJournalEntry({
    type: "LAUNCH_CREATED",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: session.playerId,
    sessionId: session.sessionId,
    currency: session.currency,
    message: "Casino demo launch token created",
    meta: {
      operatorId: session.operatorId,
      loginId: typeof loginId === "string" ? loginId : null,
      email: typeof email === "string" ? email : null,
      requestId: getRequestId(req),
    },
  });

  appendAuditEntry({
    action: "TOKEN_ISSUED",
    actor: "OPERATOR",
    result: "SUCCESS",
    playerId: session.playerId,
    sessionId: session.sessionId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      operatorId: session.operatorId,
      currency: session.currency,
      requestId: getRequestId(req),
    },
  });

  return ok(req, res, {
    launchToken,
    session,
    launchUrl: `/launch?token=${encodeURIComponent(launchToken)}`,
    gameUrl: `/index.html?launchToken=${encodeURIComponent(launchToken)}`,
    player: {
      playerId: session.playerId,
      balance: walletBalance(session.playerId),
      currency: session.currency,
      limits: LIMITS,
    },
  });
});

// Casino lobby/admin helper endpoint for reading provider-side wallet balance.
app.get("/api/wallet/player/:playerId", (req, res) => {
  const playerId = String(req.params.playerId ?? "").trim();
  const currency = String(req.query.currency ?? "EUR").trim() || "EUR";

  if (!playerId) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  const p = getOrCreatePlayer(playerId);
  touchActivePlayer(p.id, req, { currency });

  return ok(req, res, {
    playerId: p.id,
    balance: walletBalance(p.id),
    currency,
    limits: LIMITS,
  });
});

app.post("/operator/session", (req, res) => {
  if (!verifyOperatorRequest(req, res, req.body ?? {})) return;

  const { playerId, currency, token, operatorId, sessionId } = req.body ?? {};
  const id = String(playerId ?? "").trim();
  const curr = String(currency ?? "EUR").trim() || "EUR";
  const tok =
    typeof token === "string" && token.trim() ? token.trim() : undefined;

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  const session = operatorCreateSession({
    playerId: id,
    currency: curr,
    token: tok,
    operatorId: String(operatorId ?? "demo-operator"),
    sessionId:
      typeof sessionId === "string" && sessionId.trim()
        ? sessionId.trim()
        : undefined,
  });

  touchActivePlayer(session.playerId, req, {
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
  });

  appendAuditEntry({
    action: "TOKEN_ISSUED",
    actor: "OPERATOR",
    result: "SUCCESS",
    playerId: session.playerId,
    sessionId: session.sessionId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      operatorId: session.operatorId,
      currency: session.currency,
      requestId: getRequestId(req),
    },
  });

  return ok(req, res, { session });
});

app.post("/operator/launch-token", (req, res) => {
  if (!verifyOperatorRequest(req, res, req.body ?? {})) return;

  const { playerId, currency, operatorId, sessionId } = req.body ?? {};
  const id = String(playerId ?? "").trim();
  const curr = String(currency ?? "EUR").trim() || "EUR";
  const opId = String(operatorId ?? "demo-operator").trim() || "demo-operator";

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  const session = operatorCreateSession({
    playerId: id,
    currency: curr,
    operatorId: opId,
    sessionId:
      typeof sessionId === "string" && sessionId.trim()
        ? sessionId.trim()
        : undefined,
  });

  touchActivePlayer(session.playerId, req, {
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
  });

  const launchPayload = {
    playerId: session.playerId,
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
    issuedAt: Date.now(),
  };

  const launchToken = createLaunchToken(launchPayload, LAUNCH_TOKEN_SECRET);
  const timestamp = String(Date.now());
  const providerSignature = signOperatorPayload(
    { sessionId: session.sessionId, launchToken },
    OPERATOR_SHARED_SECRET,
    timestamp,
  );

  appendJournalEntry({
    type: "LAUNCH_CREATED",
    status: "SUCCESS",
    source: "OPERATOR",
    playerId: session.playerId,
    sessionId: session.sessionId,
    currency: session.currency,
    message: "Launch token created",
    meta: { operatorId: session.operatorId, requestId: getRequestId(req) },
  });

  appendAuditEntry({
    action: "TOKEN_ISSUED",
    actor: "OPERATOR",
    result: "SUCCESS",
    playerId: session.playerId,
    sessionId: session.sessionId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      operatorId: session.operatorId,
      currency: session.currency,
      requestId: getRequestId(req),
    },
  });

  return ok(req, res, {
    session,
    launchToken,
    launchUrl: `/launch?token=${encodeURIComponent(launchToken)}`,
    signature: { timestamp, value: providerSignature },
  });
});

app.get("/launch", (req, res) => {
  const token = String(req.query.token ?? "").trim();

  if (!token) {
    return fail(req, res, 400, "MISSING_TOKEN");
  }

  const verified = verifyLaunchToken(token, LAUNCH_TOKEN_SECRET);

  if (!verified.ok) {
    appendAuditEntry({
      action: "TOKEN_VERIFIED",
      actor: "PLAYER",
      result: "FAILED",
      endpoint: req.path,
      ip: requestIp(req),
      details: { error: verified.error, requestId: getRequestId(req) },
    });

    return fail(req, res, 401, mapLaunchTokenError(verified.error), {
      reason: verified.error,
    });
  }

  const session =
    operatorGetSession(verified.payload.sessionId) ?? operatorGetSession(token);

  if (!session) {
    return fail(req, res, 404, "SESSION_NOT_FOUND", {
      sessionId: verified.payload.sessionId,
    });
  }

  if (session.playerId !== verified.payload.playerId) {
    appendAuditEntry({
      action: "TOKEN_VERIFIED",
      actor: "PLAYER",
      result: "FAILED",
      playerId: verified.payload.playerId,
      sessionId: verified.payload.sessionId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        error: "session_player_mismatch",
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 401, "SESSION_PLAYER_MISMATCH", {
      sessionId: verified.payload.sessionId,
      playerId: verified.payload.playerId,
    });
  }

  appendJournalEntry({
    type: "SESSION_VALIDATED",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: session.playerId,
    sessionId: session.sessionId,
    currency: session.currency,
    message: "Launch route validated session",
    meta: { operatorId: session.operatorId, requestId: getRequestId(req) },
  });

  appendAuditEntry({
    action: "TOKEN_VERIFIED",
    actor: "PLAYER",
    result: "SUCCESS",
    playerId: session.playerId,
    sessionId: session.sessionId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      operatorId: session.operatorId,
      currency: session.currency,
      requestId: getRequestId(req),
    },
  });

  const p = getOrCreatePlayer(session.playerId);
  touchActivePlayer(p.id, req, {
    sessionId: session.sessionId,
    operatorId: session.operatorId,
    currency: session.currency,
  });

  return ok(req, res, {
    launch: {
      playerId: p.id,
      sessionId: session.sessionId,
      operatorId: session.operatorId,
      currency: session.currency,
      balance: walletBalance(p.id),
      limits: LIMITS,
    },
  });
});

app.get("/operator/balance/:playerId", (req, res) => {
  if (
    !verifyOperatorRequest(
      req,
      res,
      req.method === "GET"
        ? { params: req.params, query: req.query }
        : (req.body ?? {}),
    )
  ) {
    return;
  }

  const playerId = String(req.params.playerId ?? "").trim();

  if (!playerId) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  return ok(req, res, {
    playerId,
    balance: walletBalance(playerId),
  });
});

app.post("/operator/debit", (req, res) => {
  if (
    !verifyOperatorRequest(
      req,
      res,
      req.method === "GET"
        ? { params: req.params, query: req.query }
        : (req.body ?? {}),
    )
  ) {
    return;
  }

  const { playerId, amount, idempotencyKey } = req.body ?? {};
  const id = String(playerId ?? "").trim();
  const a = Number(amount);
  const idem = String(idempotencyKey ?? "").trim();

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  if (!Number.isFinite(a) || a <= 0) {
    return fail(req, res, 400, "INVALID_AMOUNT", { amount });
  }

  if (!idem) {
    return fail(req, res, 400, "MISSING_IDEMPOTENCY_KEY");
  }

  const result = walletDebit(id, a, idem);

  if (!result.ok) {
    return fail(req, res, 400, mapWalletError(result.error), {
      balance: result.balance,
      playerId: id,
      amount: a,
    });
  }

  return ok(req, res, {
    txId: result.tx.id,
    balance: result.balance,
    reused: result.reused,
  });
});

app.post("/operator/credit", (req, res) => {
  if (
    !verifyOperatorRequest(
      req,
      res,
      req.method === "GET"
        ? { params: req.params, query: req.query }
        : (req.body ?? {}),
    )
  ) {
    return;
  }

  const { playerId, amount, idempotencyKey } = req.body ?? {};
  const id = String(playerId ?? "").trim();
  const a = Number(amount);
  const idem = String(idempotencyKey ?? "").trim();

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  if (!Number.isFinite(a) || a <= 0) {
    return fail(req, res, 400, "INVALID_AMOUNT", { amount });
  }

  if (!idem) {
    return fail(req, res, 400, "MISSING_IDEMPOTENCY_KEY");
  }

  const result = walletCredit(id, a, idem);

  return ok(req, res, {
    txId: result.tx.id,
    balance: result.balance,
    reused: result.reused,
  });
});

app.post("/operator/rollback", (req, res) => {
  if (
    !verifyOperatorRequest(
      req,
      res,
      req.method === "GET"
        ? { params: req.params, query: req.query }
        : (req.body ?? {}),
    )
  ) {
    return;
  }

  const { playerId, originalIdempotencyKey, rollbackIdempotencyKey } =
    req.body ?? {};
  const id = String(playerId ?? "").trim();
  const original = String(originalIdempotencyKey ?? "").trim();
  const rollbackKey = String(rollbackIdempotencyKey ?? "").trim();

  if (!id) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  if (!original) {
    return fail(req, res, 400, "MISSING_ORIGINAL_IDEMPOTENCY_KEY");
  }

  if (!rollbackKey) {
    return fail(req, res, 400, "MISSING_ROLLBACK_IDEMPOTENCY_KEY");
  }

  try {
    guardTransaction(rollbackKey, "REFUND");
  } catch (error) {
    appendAuditEntry({
      action: "REFUND_REQUEST",
      actor: "OPERATOR",
      result: "FAILED",
      playerId: id,
      transactionId: rollbackKey,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        error: error instanceof Error ? error.message : "duplicate_transaction",
        originalIdempotencyKey: original,
        rollbackIdempotencyKey: rollbackKey,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 409, mapDuplicateError(error), {
      originalIdempotencyKey: original,
      rollbackIdempotencyKey: rollbackKey,
    });
  }

  const rollbackRoundId = `rollback:${id}:${original}`;
  const lockOwner = `rollback:${rollbackKey}`;
  const lockResult = acquireRoundLock(rollbackRoundId, lockOwner);

  if (!lockResult.ok) {
    appendJournalEntry({
      type: "ROUND_LOCK_REJECTED",
      status: "FAILED",
      source: "SYSTEM",
      playerId: id,
      roundId: rollbackRoundId,
      transactionId: rollbackKey,
      message: "Rollback lock rejected",
      meta: {
        owner: lockOwner,
        activeOwner: lockResult.activeLock.owner,
        originalIdempotencyKey: original,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "ROUND_LOCK_ACQUIRE",
      actor: "SYSTEM",
      result: "FAILED",
      playerId: id,
      transactionId: rollbackKey,
      roundId: rollbackRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        owner: lockOwner,
        activeOwner: lockResult.activeLock.owner,
        originalIdempotencyKey: original,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 423, "ROLLBACK_BUSY", {
      originalIdempotencyKey: original,
      rollbackIdempotencyKey: rollbackKey,
      activeOwner: lockResult.activeLock.owner,
    });
  }

  appendJournalEntry({
    type: "ROUND_LOCK_ACQUIRED",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: id,
    roundId: rollbackRoundId,
    transactionId: rollbackKey,
    message: "Rollback lock acquired",
    meta: {
      owner: lockOwner,
      originalIdempotencyKey: original,
      expiresAt: lockResult.lock.expiresAt,
      requestId: getRequestId(req),
    },
  });

  appendAuditEntry({
    action: "ROUND_LOCK_ACQUIRE",
    actor: "SYSTEM",
    result: "SUCCESS",
    playerId: id,
    transactionId: rollbackKey,
    roundId: rollbackRoundId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      owner: lockOwner,
      originalIdempotencyKey: original,
      requestId: getRequestId(req),
    },
  });

  try {
    const result = walletRollback(id, original, rollbackKey);

    if (!result.ok) {
      return fail(req, res, 400, mapWalletError(result.error), {
        balance: result.balance,
        playerId: id,
        originalIdempotencyKey: original,
        rollbackIdempotencyKey: rollbackKey,
      });
    }

    appendJournalEntry({
      type: "REFUND_ISSUED",
      status: "SUCCESS",
      source: "OPERATOR",
      playerId: id,
      roundId: rollbackRoundId,
      transactionId: result.tx.id,
      amount: result.tx.amount,
      message: "Rollback processed",
      meta: {
        originalIdempotencyKey: original,
        rollbackIdempotencyKey: rollbackKey,
        reused: result.reused,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "REFUND_REQUEST",
      actor: "OPERATOR",
      result: "SUCCESS",
      playerId: id,
      transactionId: result.tx.id,
      roundId: rollbackRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        originalIdempotencyKey: original,
        rollbackIdempotencyKey: rollbackKey,
        reused: result.reused,
        requestId: getRequestId(req),
      },
    });

    return ok(req, res, {
      txId: result.tx.id,
      balance: result.balance,
      reused: result.reused,
    });
  } finally {
    const released = releaseRoundLock(rollbackRoundId, lockOwner);

    appendJournalEntry({
      type: "ROUND_LOCK_RELEASED",
      status: released ? "SUCCESS" : "FAILED",
      source: "SYSTEM",
      playerId: id,
      roundId: rollbackRoundId,
      transactionId: rollbackKey,
      message: released
        ? "Rollback lock released"
        : "Rollback lock release skipped or owner mismatch",
      meta: {
        owner: lockOwner,
        originalIdempotencyKey: original,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "ROUND_LOCK_RELEASE",
      actor: "SYSTEM",
      result: released ? "SUCCESS" : "FAILED",
      playerId: id,
      transactionId: rollbackKey,
      roundId: rollbackRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        owner: lockOwner,
        originalIdempotencyKey: original,
        requestId: getRequestId(req),
      },
    });
  }
});

app.get("/api/round", (req, res) => {
  const p = getOrCreatePlayer(String(req.query.playerId ?? ""));
  touchActivePlayer(p.id, req);
  const now = Date.now();

  tick(now);

  const currentX =
    state.status === "playing" ? computeCurrentX(now) : undefined;
  const bee = state.status === "playing" ? getBeeState(now) : null;

  return ok(req, res, {
    serverNow: now,
    roundId: state.roundId,
    status: state.status,
    crashX: state.status === "post" ? state.crashX : 0,
    bettingOpensAt: state.bettingOpensAt,
    bettingClosesAt: state.bettingClosesAt,
    playingStartsAt: state.playingStartsAt,
    playingEndsAt: state.playingEndsAt,
    postEndsAt: state.postEndsAt,
    currentX,
    last10: state.last10,
    limits: LIMITS,
    fair: { nonce: state.nonce, serverSeedHash: state.serverSeedHash },
    beePhase: bee?.beePhase ?? "flying",
    beeFromIndex: bee?.beeFromIndex ?? 0,
    beeToIndex: bee?.beeToIndex ?? 0,
    beeTargetIndex: bee?.beeToIndex ?? 0,
    collectingOn: bee?.collectingOn ?? false,
    beePhaseStartsAt: bee?.phaseStartsAt ?? state.playingStartsAt,
    beePhaseEndsAt: bee?.phaseEndsAt ?? state.playingStartsAt,
    player: {
      id: p.id,
      balance: p.balance,
      hasBet: p.hasBet && p.betRoundId === state.roundId,
      betAmount: p.betRoundId === state.roundId ? p.betAmount : 0,
      cashed: p.betRoundId === state.roundId ? p.cashed : false,
      cashoutAtX: p.cashoutAtX,
      lastWin: p.lastWin,
      betRoundId: p.betRoundId,
    },
  });
});

app.post("/api/bet", async (req, res) => {
  const { playerId, amount, idempotencyKey } = req.body ?? {};
  tick(Date.now());

  const p = getOrCreatePlayer(String(playerId ?? ""));
  touchActivePlayer(p.id, req);
  const a = Number(amount);

  if (state.status !== "betting") {
    return fail(req, res, 400, "BETTING_CLOSED", {
      activeRoundId: state.roundId,
      activeStatus: state.status,
    });
  }

  if (!Number.isFinite(a) || a <= 0) {
    return fail(req, res, 400, "INVALID_AMOUNT", { amount });
  }

  if (a < LIMITS.minBet || a > LIMITS.maxBet) {
    return fail(req, res, 400, "BET_LIMIT_EXCEEDED", {
      amount: a,
      limits: LIMITS,
    });
  }

  if (p.hasBet && p.betRoundId === state.roundId) {
    return fail(req, res, 400, "BET_ALREADY_EXISTS", {
      roundId: state.roundId,
      playerId: p.id,
    });
  }

  const idem = String(idempotencyKey ?? `bet:${state.roundId}:${p.id}`);

  try {
    guardTransaction(idem, "BET");
  } catch (error) {
    appendAuditEntry({
      action: "BET_REQUEST",
      actor: "PLAYER",
      result: "FAILED",
      playerId: p.id,
      transactionId: idem,
      roundId: state.roundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        amount: a,
        error: error instanceof Error ? error.message : "duplicate_transaction",
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 409, mapDuplicateError(error), {
      transactionId: idem,
      roundId: state.roundId,
    });
  }

  const debit = walletDebit(p.id, a, idem);

  if (!debit.ok) {
    return fail(req, res, 400, mapWalletError(debit.error), {
      balance: debit.balance,
      amount: a,
      playerId: p.id,
    });
  }

  p.hasBet = true;
  p.betAmount = a;
  p.betRoundId = state.roundId;
  p.cashed = false;
  p.cashoutAtX = null;
  p.lastWin = null;
  p.balance = debit.balance;

  appendJournalEntry({
    type: "BET_PLACED",
    status: "SUCCESS",
    source: "GAME",
    playerId: p.id,
    roundId: state.roundId,
    transactionId: idem,
    amount: a,
    message: "Bet accepted",
    meta: {
      txId: debit.tx.id,
      reused: debit.reused,
      requestId: getRequestId(req),
    },
  });

  appendAuditEntry({
    action: "BET_REQUEST",
    actor: "PLAYER",
    result: "SUCCESS",
    playerId: p.id,
    transactionId: idem,
    roundId: state.roundId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      amount: a,
      txId: debit.tx.id,
      reused: debit.reused,
      requestId: getRequestId(req),
    },
  });

  await emitGameWebhook("BET_ACCEPTED", {
    playerId: p.id,
    roundId: state.roundId,
    transactionId: idem,
    amount: a,
    meta: { walletTxId: debit.tx.id, reused: debit.reused },
  });

  return ok(req, res, {
    roundId: state.roundId,
    playerId: p.id,
    amount: a,
    balance: debit.balance,
    txId: debit.tx.id,
    reused: debit.reused,
  });
});

app.post("/api/cashout", async (req, res) => {
  const { playerId, roundId, idempotencyKey, transactionId } = req.body ?? {};
  const now = Date.now();

  tick(now);

  const p = getOrCreatePlayer(String(playerId ?? ""));
  touchActivePlayer(p.id, req);
  const requestedRoundId = String(roundId ?? "").trim();

  if (!requestedRoundId) {
    return fail(req, res, 400, "MISSING_ROUND_ID");
  }

  if (state.status !== "playing") {
    return fail(req, res, 400, "ROUND_NOT_PLAYING", {
      requestedRoundId,
      activeRoundId: state.roundId,
      activeStatus: state.status,
    });
  }

  if (requestedRoundId !== state.roundId) {
    appendAuditEntry({
      action: "WIN_REQUEST",
      actor: "PLAYER",
      result: "FAILED",
      playerId: p.id,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        error: "round_mismatch",
        activeRoundId: state.roundId,
        providedRoundId: requestedRoundId,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 400, "ROUND_MISMATCH", {
      requestedRoundId,
      activeRoundId: state.roundId,
    });
  }

  if (!p.hasBet || p.betRoundId !== requestedRoundId || p.betAmount <= 0) {
    return fail(req, res, 400, "NO_BET_FOR_ROUND", {
      requestedRoundId,
      playerBetRoundId: p.betRoundId,
      playerId: p.id,
    });
  }

  if (p.cashed) {
    return fail(req, res, 400, "ALREADY_CASHED", {
      roundId: requestedRoundId,
      playerId: p.id,
    });
  }

  const expectedIdempotencyKey = `cashout:${requestedRoundId}:${p.id}`;
  const providedIdempotencyKey = String(
    idempotencyKey ?? transactionId ?? "",
  ).trim();

  if (!providedIdempotencyKey) {
    appendAuditEntry({
      action: "WIN_REQUEST",
      actor: "PLAYER",
      result: "FAILED",
      playerId: p.id,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        error: "missing_idempotency_key",
        expectedIdempotencyKey,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 400, "MISSING_IDEMPOTENCY_KEY", {
      expectedIdempotencyKey,
      requestedRoundId,
    });
  }

  if (providedIdempotencyKey !== expectedIdempotencyKey) {
    appendAuditEntry({
      action: "WIN_REQUEST",
      actor: "PLAYER",
      result: "FAILED",
      playerId: p.id,
      transactionId: providedIdempotencyKey,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        error: "idempotency_key_mismatch",
        expectedIdempotencyKey,
        providedIdempotencyKey,
        transactionIdAliasUsed: !idempotencyKey && !!transactionId,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 400, "IDEMPOTENCY_KEY_MISMATCH", {
      expectedIdempotencyKey,
      providedIdempotencyKey,
      requestedRoundId,
    });
  }

  const idem = providedIdempotencyKey;
  const x = computeCurrentX(now);

  let payout = p.betAmount * x;
  if (payout > LIMITS.maxWin) payout = LIMITS.maxWin;

  try {
    guardTransaction(idem, "CASHOUT");
  } catch (error) {
    appendAuditEntry({
      action: "WIN_REQUEST",
      actor: "PLAYER",
      result: "FAILED",
      playerId: p.id,
      transactionId: idem,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        payout,
        cashoutX: x,
        error: error instanceof Error ? error.message : "duplicate_transaction",
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 409, mapDuplicateError(error), {
      transactionId: idem,
      roundId: requestedRoundId,
    });
  }

  const lockOwner = idem;
  const lockResult = acquireRoundLock(requestedRoundId, lockOwner);

  if (!lockResult.ok) {
    appendJournalEntry({
      type: "ROUND_LOCK_REJECTED",
      status: "FAILED",
      source: "SYSTEM",
      playerId: p.id,
      roundId: requestedRoundId,
      transactionId: idem,
      amount: payout,
      message: "Cashout lock rejected",
      meta: {
        owner: lockOwner,
        activeOwner: lockResult.activeLock.owner,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "ROUND_LOCK_ACQUIRE",
      actor: "SYSTEM",
      result: "FAILED",
      playerId: p.id,
      transactionId: idem,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        owner: lockOwner,
        activeOwner: lockResult.activeLock.owner,
        requestId: getRequestId(req),
      },
    });

    return fail(req, res, 423, "ROUND_BUSY", {
      roundId: requestedRoundId,
      activeOwner: lockResult.activeLock.owner,
    });
  }

  appendJournalEntry({
    type: "ROUND_LOCK_ACQUIRED",
    status: "SUCCESS",
    source: "SYSTEM",
    playerId: p.id,
    roundId: requestedRoundId,
    transactionId: idem,
    amount: payout,
    message: "Cashout lock acquired",
    meta: {
      owner: lockOwner,
      expiresAt: lockResult.lock.expiresAt,
      transactionIdAliasUsed: !idempotencyKey && !!transactionId,
      requestId: getRequestId(req),
    },
  });

  appendAuditEntry({
    action: "ROUND_LOCK_ACQUIRE",
    actor: "SYSTEM",
    result: "SUCCESS",
    playerId: p.id,
    transactionId: idem,
    roundId: requestedRoundId,
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      owner: lockOwner,
      transactionIdAliasUsed: !idempotencyKey && !!transactionId,
      requestId: getRequestId(req),
    },
  });

  try {
    const credit = walletCredit(p.id, payout, idem);

    if (!credit.ok) {
      return fail(req, res, 500, "WALLET_CREDIT_FAILED", {
        playerId: p.id,
        roundId: requestedRoundId,
        transactionId: idem,
      });
    }

    p.cashed = true;
    p.cashoutAtX = x;
    p.lastWin = payout;
    p.balance = credit.balance;

    appendJournalEntry({
      type: "WIN_SETTLED",
      status: "SUCCESS",
      source: "GAME",
      playerId: p.id,
      roundId: requestedRoundId,
      transactionId: idem,
      amount: payout,
      message: "Cashout settled",
      meta: {
        txId: credit.tx.id,
        reused: credit.reused,
        cashoutX: x,
        transactionIdAliasUsed: !idempotencyKey && !!transactionId,
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "WIN_REQUEST",
      actor: "PLAYER",
      result: "SUCCESS",
      playerId: p.id,
      transactionId: idem,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: {
        payout,
        txId: credit.tx.id,
        reused: credit.reused,
        cashoutX: x,
        transactionIdAliasUsed: !idempotencyKey && !!transactionId,
        requestId: getRequestId(req),
      },
    });

    void getPersistence().appendEvent({
      id: randomUUID(),
      type: "cashout",
      roundId: requestedRoundId,
      at: Date.now(),
      payload: {
        playerId: p.id,
        payout,
        cashoutX: x,
        txId: credit.tx.id,
        reused: credit.reused,
      },
    });

    await emitGameWebhook("WIN_SETTLED", {
      playerId: p.id,
      roundId: requestedRoundId,
      transactionId: idem,
      amount: payout,
      meta: {
        walletTxId: credit.tx.id,
        reused: credit.reused,
        cashoutX: x,
        transactionIdAliasUsed: !idempotencyKey && !!transactionId,
      },
    });

    return ok(req, res, {
      roundId: requestedRoundId,
      playerId: p.id,
      cashoutX: x,
      payout,
      balance: credit.balance,
      txId: credit.tx.id,
      reused: credit.reused,
      idempotencyKey: idem,
    });
  } finally {
    const released = releaseRoundLock(requestedRoundId, lockOwner);

    appendJournalEntry({
      type: "ROUND_LOCK_RELEASED",
      status: released ? "SUCCESS" : "FAILED",
      source: "SYSTEM",
      playerId: p.id,
      roundId: requestedRoundId,
      transactionId: idem,
      amount: payout,
      message: released
        ? "Cashout lock released"
        : "Cashout lock release skipped or owner mismatch",
      meta: { owner: lockOwner, requestId: getRequestId(req) },
    });

    appendAuditEntry({
      action: "ROUND_LOCK_RELEASE",
      actor: "SYSTEM",
      result: released ? "SUCCESS" : "FAILED",
      playerId: p.id,
      transactionId: idem,
      roundId: requestedRoundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: { owner: lockOwner, requestId: getRequestId(req) },
    });
  }
});

app.post("/webhook/callback", (req, res) => {
  const timestamp = String(req.header("x-operator-timestamp") ?? "");
  const signature = String(req.header("x-operator-signature") ?? "");

  const verified = verifyPayloadSignature({
    payload: req.body ?? {},
    timestamp,
    signature,
    secret: CALLBACK_SECRET,
  });

  if (!verified.ok) {
    appendJournalEntry({
      type: "SIGNATURE_REJECTED",
      status: "FAILED",
      source: "WEBHOOK",
      transactionId: req.body?.transactionId,
      playerId: req.body?.playerId,
      roundId: req.body?.roundId,
      amount: req.body?.amount,
      currency: req.body?.currency,
      message: "Invalid webhook signature",
      meta: {
        error: verified.error,
        body: req.body ?? {},
        requestId: getRequestId(req),
      },
    });

    appendAuditEntry({
      action: "SIGNATURE_CHECK",
      actor: "WEBHOOK",
      result: "FAILED",
      playerId: req.body?.playerId,
      transactionId: req.body?.transactionId,
      roundId: req.body?.roundId,
      endpoint: req.path,
      ip: requestIp(req),
      details: { error: verified.error, requestId: getRequestId(req) },
    });

    return fail(req, res, 401, mapSignatureError(verified.error, "webhook"), {
      reason: verified.error,
    });
  }

  appendJournalEntry({
    type: "SIGNATURE_VERIFIED",
    status: "SUCCESS",
    source: "WEBHOOK",
    transactionId: req.body?.transactionId,
    playerId: req.body?.playerId,
    sessionId: req.body?.sessionId,
    roundId: req.body?.roundId,
    amount: req.body?.amount,
    currency: req.body?.currency,
    message: `Webhook accepted: ${String(req.body?.event ?? "UNKNOWN")}`,
    meta: { ...(req.body ?? {}), requestId: getRequestId(req) },
  });

  appendAuditEntry({
    action: "SIGNATURE_CHECK",
    actor: "WEBHOOK",
    result: "SUCCESS",
    playerId: req.body?.playerId,
    sessionId: req.body?.sessionId,
    transactionId: req.body?.transactionId,
    roundId: req.body?.roundId,
    endpoint: req.path,
    ip: requestIp(req),
    details: { ...(req.body ?? {}), requestId: getRequestId(req) },
  });

  return ok(req, res, { accepted: true });
});

app.get("/health", (req, res) => {
  const uptimeSec = Math.floor(process.uptime());

  return ok(req, res, {
    status: "ok",
    service: PROVIDER_INFO.name,
    version: PROVIDER_INFO.version,
    environment: IS_PROD ? "production" : "development",
    uptimeSec,
    serverTime: new Date().toISOString(),
    checks: {
      engineInitialized: Boolean(engine),
      persistenceReady: true,
      debugRoutesEnabled: ENABLE_DEBUG_ROUTES,
      callbackConfigured: Boolean(CALLBACK_URL && CALLBACK_SECRET),
      operatorSigningConfigured: Boolean(OPERATOR_SHARED_SECRET),
      launchTokenConfigured: Boolean(LAUNCH_TOKEN_SECRET),
    },
  });
});

app.get("/provider/info", (req, res) => {
  return ok(req, res, {
    provider: PROVIDER_INFO,
    environment: IS_PROD ? "production" : "development",
    limits: LIMITS,
    callbacks: {
      configured: Boolean(CALLBACK_URL && CALLBACK_SECRET),
    },
    features: {
      launch: true,
      session: true,
      balance: true,
      debit: true,
      credit: true,
      rollback: true,
      provablyFair: true,
      inquiry: true,
    },
  });
});

app.get("/provider/version", (req, res) => {
  return ok(req, res, {
    name: PROVIDER_INFO.name,
    displayName: PROVIDER_INFO.displayName,
    version: PROVIDER_INFO.version,
    environment: IS_PROD ? "production" : "development",
  });
});

app.get("/provider/round/:roundId", async (req, res) => {
  const roundId = String(req.params.roundId ?? "").trim();

  if (!roundId) {
    return fail(req, res, 400, "MISSING_ROUND_ID");
  }

  const persistence = getPersistence();
  const persistedRound = await persistence.getRound(roundId);
  const persistedReveal = await persistence.getReveal(roundId);

  const journalEntries = getJournalEntries().filter(
    (entry) => entry.roundId === roundId,
  );
  const auditEntries = getAuditEntries().filter(
    (entry) => entry.roundId === roundId,
  );

  const liveRound =
    state?.roundId === roundId ? buildLiveRoundSnapshot(Date.now()) : null;

  if (
    !persistedRound &&
    !liveRound &&
    journalEntries.length === 0 &&
    auditEntries.length === 0
  ) {
    return fail(req, res, 404, "NOT_FOUND", { roundId });
  }

  return ok(req, res, {
    roundId,
    liveRound,
    persistedRound,
    persistedReveal,
    journalEntries,
    auditEntries,
  });
});

app.get("/provider/transaction/:id", (req, res) => {
  const id = String(req.params.id ?? "").trim();

  if (!id) {
    return fail(req, res, 400, "BAD_REQUEST", { field: "id" });
  }

  const result = findTransactionById(id);

  if (
    !result.walletTx &&
    result.journalEntries.length === 0 &&
    result.auditEntries.length === 0
  ) {
    return fail(req, res, 404, "NOT_FOUND", { transactionId: id });
  }

  return ok(req, res, {
    transactionId: id,
    ...result,
  });
});

app.get("/provider/active-players", (req, res) => {
  return ok(req, res, getActivePlayerRecords());
});

app.get("/provider/player/:playerId/history", (req, res) => {
  const playerId = String(req.params.playerId ?? "").trim();
  const limit = parseLimit(req.query.limit, 50, 1, 200);

  if (!playerId) {
    return fail(req, res, 400, "MISSING_PLAYER_ID");
  }

  const livePlayer = players.get(playerId) ?? null;
  const walletAccount =
    getAllWalletAccounts().find((account) => account.playerId === playerId) ??
    null;
  const walletTransactions = getAllWalletTransactions()
    .filter((tx) => tx.playerId === playerId)
    .slice(0, limit);
  const operatorSessions = getAllOperatorSessions()
    .filter((session) => session.playerId === playerId)
    .slice(0, limit);
  const journalEntries = getJournalEntries()
    .filter((entry) => entry.playerId === playerId)
    .slice(-limit)
    .reverse();
  const auditEntries = getAuditEntries()
    .filter((entry) => entry.playerId === playerId)
    .slice(-limit)
    .reverse();

  return ok(req, res, {
    playerId,
    livePlayer,
    walletAccount,
    walletTransactions,
    operatorSessions,
    journalEntries,
    auditEntries,
    limit,
  });
});

app.post("/provider/fair/verify", (req, res) => {
  const { serverSeed, nonce, expectedHash, expectedCrash } = req.body ?? {};

  const normalizedServerSeed = String(serverSeed ?? "").trim();
  const normalizedNonce = Number(nonce);

  if (!normalizedServerSeed) {
    return fail(req, res, 400, "BAD_REQUEST", { field: "serverSeed" });
  }

  if (!Number.isFinite(normalizedNonce) || normalizedNonce <= 0) {
    return fail(req, res, 400, "BAD_REQUEST", { field: "nonce", value: nonce });
  }

  const verification = verifyProvablyFair({
    serverSeed: normalizedServerSeed,
    nonce: normalizedNonce,
    expectedHash: typeof expectedHash === "string" ? expectedHash : undefined,
    expectedCrash:
      typeof expectedCrash === "number" ? expectedCrash : undefined,
  });

  appendJournalEntry({
    type: "FAIR_VERIFIED",
    status:
      verification.hashMatches === false || verification.crashMatches === false
        ? "FAILED"
        : "SUCCESS",
    source: "SYSTEM",
    message: "Provably fair verification executed",
    meta: {
      nonce: normalizedNonce,
      expectedHash,
      expectedCrash,
      computedHash: verification.computedHash,
      computedCrash: verification.computedCrash,
      requestId: getRequestId(req),
    },
  });

  appendAuditEntry({
    action: "FAIR_VERIFY",
    actor: "SYSTEM",
    result:
      verification.hashMatches === false || verification.crashMatches === false
        ? "FAILED"
        : "SUCCESS",
    endpoint: req.path,
    ip: requestIp(req),
    details: {
      nonce: normalizedNonce,
      expectedHash,
      expectedCrash,
      computedHash: verification.computedHash,
      computedCrash: verification.computedCrash,
      requestId: getRequestId(req),
    },
  });

  return ok(req, res, {
    verification,
  });
});

if (ENABLE_DEBUG_ROUTES) {
  app.get("/internal/state", async (req, res) => {
    const persistence = getPersistence();

    const [persistedState, activeRound, liveRound] = await Promise.all([
      persistence.getState(),
      persistence
        .getState()
        .then((s) =>
          s.activeRoundId
            ? persistence.getRound(s.activeRoundId)
            : Promise.resolve(null),
        ),
      Promise.resolve(buildLiveRoundSnapshot(Date.now())),
    ]);

    return ok(req, res, {
      config: {
        port: PORT,
        isProd: IS_PROD,
        debugRoutesEnabled: ENABLE_DEBUG_ROUTES,
        houseEdge: HOUSE_EDGE,
        limits: LIMITS,
      },
      runtime: {
        lastCompletedRoundId,
        playerCount: players.size,
        activePlayerCount: getActivePlayerRecords().activeCount,
        activeWindowMs: ACTIVE_PLAYER_WINDOW_MS,
        tickIntervalActive: Boolean(tickInterval),
      },
      liveRound,
      persistedState,
      persistedActiveRound: activeRound,
    });
  });

  app.get("/internal/players", (req, res) => {
    return ok(req, res, buildPlayerSnapshot());
  });

  app.get("/internal/player/:playerId", (req, res) => {
    const playerId = String(req.params.playerId ?? "").trim();

    if (!playerId) {
      return fail(req, res, 400, "MISSING_PLAYER_ID");
    }

    const livePlayer = players.get(playerId) ?? null;
    const walletAccount =
      getAllWalletAccounts().find((account) => account.playerId === playerId) ??
      null;
    const walletTransactions = getAllWalletTransactions().filter(
      (tx) => tx.playerId === playerId,
    );
    const operatorSessions = getAllOperatorSessions().filter(
      (session) => session.playerId === playerId,
    );
    const journalEntries = getJournalEntries().filter(
      (entry) => entry.playerId === playerId,
    );
    const auditEntries = getAuditEntries().filter(
      (entry) => entry.playerId === playerId,
    );

    return ok(req, res, {
      playerId,
      livePlayer,
      walletAccount,
      walletTransactions,
      operatorSessions,
      journalEntries,
      auditEntries,
    });
  });

  app.get("/internal/journal", (req, res) => {
    const limit = parseLimit(req.query.limit, 200, 1, 1000);
    const entries = getJournalEntries();

    return ok(req, res, {
      total: entries.length,
      entries: entries.slice(-limit).reverse(),
      limit,
    });
  });

  app.get("/internal/audit", (req, res) => {
    const limit = parseLimit(req.query.limit, 200, 1, 1000);
    const entries = getAuditEntries();

    return ok(req, res, {
      total: entries.length,
      entries: entries.slice(-limit).reverse(),
      limit,
    });
  });

  app.get("/internal/rounds", async (req, res) => {
    const persistence = getPersistence();
    const limit = parseLimit(req.query.limit, 20, 1, 200);
    const rounds = await persistence.getRecentRounds(limit);

    return ok(req, res, {
      live: buildLiveRoundSnapshot(Date.now()),
      persisted: rounds,
      limit,
    });
  });

  app.get("/internal/reveals", async (req, res) => {
    const persistence = getPersistence();
    const limit = parseLimit(req.query.limit, 20, 1, 200);
    const reveals = await persistence.getRecentReveals(limit);

    return ok(req, res, {
      current: engine.getFairCurrent(),
      liveHistory: engine.getFairHistory(limit),
      persistedHistory: reveals,
      limit,
    });
  });

  app.get("/internal/persistence", async (req, res) => {
    const persistence = getPersistence();
    const limit = parseLimit(req.query.limit, 20, 1, 200);
    const persistedState = await persistence.getState();

    const [activeRound, recentRounds, recentReveals] = await Promise.all([
      persistedState.activeRoundId
        ? persistence.getRound(persistedState.activeRoundId)
        : Promise.resolve(null),
      persistence.getRecentRounds(limit),
      persistence.getRecentReveals(limit),
    ]);

    return ok(req, res, {
      state: persistedState,
      activeRound,
      recentRounds,
      recentReveals,
      limit,
    });
  });

  app.get("/internal/round-locks", (req, res) => {
    return ok(req, res, { locks: getAllRoundLocks() });
  });
}


type OddsApiOutcome = {
  name: string;
  price: number;
};

type OddsApiMarket = {
  key: string;
  last_update?: string;
  outcomes?: OddsApiOutcome[];
};

type OddsApiBookmaker = {
  key: string;
  title: string;
  last_update?: string;
  markets?: OddsApiMarket[];
};

type OddsApiEvent = {
  id: string;
  sport_key?: string;
  sport_title?: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers?: OddsApiBookmaker[];
};

type PublicSportsbookSelection = {
  selectionId: string;
  label: string;
  odds: number;
};

type PublicSportsbookMarket = {
  marketId: string;
  name: string;
  status: "open";
  selections: PublicSportsbookSelection[];
};

type PublicSportsbookEvent = {
  eventId: string;
  sport: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  startsAt: string;
  status: "scheduled" | "live";
  markets: PublicSportsbookMarket[];
  createdAt: string;
  updatedAt: string;
  sourceEventId: string;
  bookmaker?: string;
};

function sportsbookSelectionId(name: string, homeTeam: string, awayTeam: string) {
  const normalized = name.trim().toLowerCase();

  if (normalized === homeTeam.trim().toLowerCase()) return "home";
  if (normalized === awayTeam.trim().toLowerCase()) return "away";
  if (normalized === "draw") return "draw";

  return normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "selection";
}

function pickSportsbookBookmaker(event: OddsApiEvent) {
  return (event.bookmakers ?? []).find((bookmaker) =>
    (bookmaker.markets ?? []).some((market) => market.key === "h2h" && (market.outcomes ?? []).length > 0),
  );
}

function mapOddsApiEventToPublicSportsbookEvent(event: OddsApiEvent): PublicSportsbookEvent | null {
  const bookmaker = pickSportsbookBookmaker(event);
  const h2hMarket = (bookmaker?.markets ?? []).find((market) => market.key === "h2h");

  if (!h2hMarket?.outcomes?.length) return null;

  const now = new Date().toISOString();
  const startsAtMs = new Date(event.commence_time).getTime();

  return {
    eventId: `odds_${event.id}`,
    sourceEventId: event.id,
    sport: event.sport_title ?? event.sport_key ?? "Sports",
    league: bookmaker?.title ? `Live Odds • ${bookmaker.title}` : "Live Odds",
    homeTeam: event.home_team,
    awayTeam: event.away_team,
    startsAt: event.commence_time,
    status: Number.isFinite(startsAtMs) && startsAtMs <= Date.now() ? "live" : "scheduled",
    bookmaker: bookmaker?.title,
    markets: [
      {
        marketId: "h2h",
        name: "Match Winner",
        status: "open",
        selections: h2hMarket.outcomes.map((selection: OddsApiOutcome) => ({
          selectionId: sportsbookSelectionId(selection.name, event.home_team, event.away_team),
          label: selection.name,
          odds: Number(selection.price),
        })),
      },
    ],
    createdAt: now,
    updatedAt: h2hMarket.last_update ?? bookmaker?.last_update ?? now,
  };
}

async function fetchLiveSportsbookEvents(sportFilter: string) {
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) {
    throw new Error("ODDS_API_KEY is missing. Add it to server/.env");
  }

  const region = process.env.SPORTS_REGION || "eu";
  const markets = process.env.SPORTS_MARKETS || "h2h";
  const oddsFormat = process.env.SPORTS_ODDS_FORMAT || "decimal";

  const url = new URL("https://api.the-odds-api.com/v4/sports/upcoming/odds/");
  url.searchParams.set("apiKey", apiKey);
  url.searchParams.set("regions", region);
  url.searchParams.set("markets", markets);
  url.searchParams.set("oddsFormat", oddsFormat);

  const response = await fetch(url);
  const data = (await response.json().catch(() => null)) as unknown;

  if (!response.ok) {
    const message =
      data && typeof data === "object" && "message" in data
        ? String((data as { message?: unknown }).message)
        : `The Odds API request failed with HTTP ${response.status}`;

    throw new Error(message);
  }

  if (!Array.isArray(data)) {
    throw new Error("The Odds API response was not an array.");
  }

  return (data as OddsApiEvent[])
    .map(mapOddsApiEventToPublicSportsbookEvent)
    .filter((event): event is PublicSportsbookEvent => Boolean(event))
    .filter((event) => !sportFilter || event.sport.toLowerCase().includes(sportFilter))
    .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
}

app.get(["/api/casino/sportsbook/events", "/api/casino/sportbook/events"], async (req, res) => {
  const sport = String(req.query.sport ?? "").trim().toLowerCase();

  try {
    const events = await fetchLiveSportsbookEvents(sport);
    return ok(req, res, {
      events,
      total: events.length,
      source: "the-odds-api",
      region: process.env.SPORTS_REGION || "eu",
      markets: process.env.SPORTS_MARKETS || "h2h",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Live odds could not be fetched.";
    console.warn("live_sportsbook_events_failed", message);

    return fail(req, res, 500, "INTERNAL_ERROR", {
      reason: message,
    });
  }
});


async function bootstrap() {
  const persistence = createPersistence();
  await persistence.init();

  engine = new RoundEngine({
    PREP_SECONDS,
    BETTING_SECONDS,
    POST_SECONDS,
    FLOWER_COUNT,
    START_DELAY_MS,
    ON_FLOWER_MIN_MS,
    ON_FLOWER_MAX_MS,
    FLY_MIN_MS,
    FLY_MAX_MS,
    P_CHANGE_FLOWER,
    MAX_CRASH_X,
    X_SPEED_STEPS,
  });

  await engine.init();
  state = engine.getState();
  lastCompletedRoundId = null;

  if (tickInterval) clearInterval(tickInterval);
  tickInterval = setInterval(() => tick(Date.now()), 25);

  app.listen(PORT, "0.0.0.0", () => {
    console.log(
      `✅ Server running at http://0.0.0.0:${PORT} (use your LAN IP for mobile)`,
    );
  });
}

bootstrap().catch((error) => {
  console.error("Bootstrap error:", error);
  process.exit(1);
});
