type RoundLockEntry = {
  roundId: string;
  owner: string;
  acquiredAt: number;
  expiresAt: number;
};

const roundLocks = new Map<string, RoundLockEntry>();
const DEFAULT_LOCK_TTL_MS = 10_000;

export function acquireRoundLock(
  roundId: string,
  owner: string,
  ttlMs: number = DEFAULT_LOCK_TTL_MS
): { ok: true; lock: RoundLockEntry } | { ok: false; activeLock: RoundLockEntry } {
  const now = Date.now();
  const existing = roundLocks.get(roundId);

  if (existing) {
    if (existing.expiresAt <= now) {
      roundLocks.delete(roundId);
    } else {
      return { ok: false, activeLock: existing };
    }
  }

  const lock: RoundLockEntry = {
    roundId,
    owner,
    acquiredAt: now,
    expiresAt: now + ttlMs,
  };

  roundLocks.set(roundId, lock);
  return { ok: true, lock };
}

export function releaseRoundLock(roundId: string, owner?: string): boolean {
  const existing = roundLocks.get(roundId);
  if (!existing) return false;

  if (owner && existing.owner !== owner) {
    return false;
  }

  roundLocks.delete(roundId);
  return true;
}

export function getRoundLock(roundId: string): RoundLockEntry | null {
  const existing = roundLocks.get(roundId);
  if (!existing) return null;

  if (existing.expiresAt <= Date.now()) {
    roundLocks.delete(roundId);
    return null;
  }

  return existing;
}

export function getAllRoundLocks(): RoundLockEntry[] {
  const now = Date.now();

  for (const [roundId, lock] of roundLocks.entries()) {
    if (lock.expiresAt <= now) {
      roundLocks.delete(roundId);
    }
  }

  return Array.from(roundLocks.values());
}
