"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLaunchToken = createLaunchToken;
exports.verifyLaunchToken = verifyLaunchToken;
const crypto_1 = __importDefault(require("crypto"));
function base64url(input) {
    return Buffer.from(input)
        .toString("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
}
function fromBase64url(input) {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4 || 4)) % 4);
    return Buffer.from(padded, "base64").toString("utf8");
}
function signSegment(segment, secret) {
    return base64url(crypto_1.default.createHmac("sha256", secret).update(segment).digest());
}
function createLaunchToken(payload, secret) {
    const encoded = base64url(JSON.stringify(payload));
    const sig = signSegment(encoded, secret);
    return `${encoded}.${sig}`;
}
function verifyLaunchToken(token, secret, maxAgeMs = 1000 * 60 * 60 * 12) {
    const [encoded, sig] = String(token || "").split(".");
    if (!encoded || !sig)
        return { ok: false, error: "invalid_token_format" };
    const expected = signSegment(encoded, secret);
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto_1.default.timingSafeEqual(sigBuf, expBuf)) {
        return { ok: false, error: "invalid_token_signature" };
    }
    try {
        const payload = JSON.parse(fromBase64url(encoded));
        if (!payload?.playerId || !payload?.sessionId || !payload?.operatorId || !payload?.currency || !payload?.issuedAt) {
            return { ok: false, error: "invalid_token_payload" };
        }
        if (Date.now() - payload.issuedAt > maxAgeMs) {
            return { ok: false, error: "token_expired" };
        }
        return { ok: true, payload };
    }
    catch {
        return { ok: false, error: "invalid_token_payload" };
    }
}
