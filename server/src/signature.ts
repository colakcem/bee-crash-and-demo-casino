import crypto from "crypto";

export type SignedHeaders = {
  timestamp: string;
  signature: string;
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function signOperatorPayload(payload: unknown, secret: string, timestamp: string) {
  const body = stableStringify(payload);
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifyOperatorPayloadSignature(params: {
  payload: unknown;
  timestamp: string;
  signature: string;
  secret: string;
  maxSkewMs?: number;
}) {
  const { payload, timestamp, signature, secret } = params;
  const maxSkewMs = params.maxSkewMs ?? 1000 * 60 * 5;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false as const, error: "invalid_timestamp" };
  if (Math.abs(Date.now() - ts) > maxSkewMs) return { ok: false as const, error: "timestamp_out_of_range" };

  const expected = signOperatorPayload(payload, secret, String(timestamp));
  const sigBuf = Buffer.from(String(signature));
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false as const, error: "invalid_signature" };
  }
  return { ok: true as const };
}

export function signPayload(payload: unknown, secret: string, timestamp = String(Date.now())): SignedHeaders {
  return {
    timestamp,
    signature: signOperatorPayload(payload, secret, timestamp),
  };
}

export function verifyPayloadSignature(params: {
  payload: unknown;
  timestamp: string;
  signature: string;
  secret: string;
  maxSkewMs?: number;
}) {
  return verifyOperatorPayloadSignature(params);
}

export function createSignedHeaders(payload: unknown, secret: string, timestamp = String(Date.now())) {
  const signed = signPayload(payload, secret, timestamp);
  return {
    "x-operator-timestamp": signed.timestamp,
    "x-operator-signature": signed.signature,
  };
}
