import crypto from "crypto";

export type LaunchTokenPayload = {
  playerId: string;
  sessionId: string;
  operatorId: string;
  currency: string;
  issuedAt: number;
};

function base64url(input: string | Buffer) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function fromBase64url(input: string) {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4 || 4)) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}

function signSegment(segment: string, secret: string) {
  return base64url(crypto.createHmac("sha256", secret).update(segment).digest());
}

export function createLaunchToken(payload: LaunchTokenPayload, secret: string) {
  const encoded = base64url(JSON.stringify(payload));
  const sig = signSegment(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifyLaunchToken(
  token: string,
  secret: string,
  maxAgeMs = 1000 * 60 * 60 * 12
): { ok: true; payload: LaunchTokenPayload } | { ok: false; error: string } {
  const [encoded, sig] = String(token || "").split(".");
  if (!encoded || !sig) return { ok: false, error: "invalid_token_format" };

  const expected = signSegment(encoded, secret);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: "invalid_token_signature" };
  }

  try {
    const payload = JSON.parse(fromBase64url(encoded)) as LaunchTokenPayload;
    if (!payload?.playerId || !payload?.sessionId || !payload?.operatorId || !payload?.currency || !payload?.issuedAt) {
      return { ok: false, error: "invalid_token_payload" };
    }
    if (Date.now() - payload.issuedAt > maxAgeMs) {
      return { ok: false, error: "token_expired" };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, error: "invalid_token_payload" };
  }
}
