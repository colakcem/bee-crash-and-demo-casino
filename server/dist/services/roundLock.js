"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.acquireRoundLock = acquireRoundLock;
exports.releaseRoundLock = releaseRoundLock;
exports.getRoundLock = getRoundLock;
exports.getAllRoundLocks = getAllRoundLocks;
const roundLocks = new Map();
const DEFAULT_LOCK_TTL_MS = 10_000;
function acquireRoundLock(roundId, owner, ttlMs = DEFAULT_LOCK_TTL_MS) {
    const now = Date.now();
    const existing = roundLocks.get(roundId);
    if (existing) {
        if (existing.expiresAt <= now) {
            roundLocks.delete(roundId);
        }
        else {
            return { ok: false, activeLock: existing };
        }
    }
    const lock = {
        roundId,
        owner,
        acquiredAt: now,
        expiresAt: now + ttlMs,
    };
    roundLocks.set(roundId, lock);
    return { ok: true, lock };
}
function releaseRoundLock(roundId, owner) {
    const existing = roundLocks.get(roundId);
    if (!existing)
        return false;
    if (owner && existing.owner !== owner) {
        return false;
    }
    roundLocks.delete(roundId);
    return true;
}
function getRoundLock(roundId) {
    const existing = roundLocks.get(roundId);
    if (!existing)
        return null;
    if (existing.expiresAt <= Date.now()) {
        roundLocks.delete(roundId);
        return null;
    }
    return existing;
}
function getAllRoundLocks() {
    const now = Date.now();
    for (const [roundId, lock] of roundLocks.entries()) {
        if (lock.expiresAt <= now) {
            roundLocks.delete(roundId);
        }
    }
    return Array.from(roundLocks.values());
}
