import crypto from "crypto";

export function generateServerSeed() {
  return crypto.randomBytes(32).toString("hex");
}

export function hashServerSeed(seed: string) {
  return crypto.createHash("sha256").update(seed).digest("hex");
}

export const MAX_CRASH_POINT = 1000;

export function generateCrashPoint(serverSeed: string, nonce: number) {
  const hmac = crypto
    .createHmac("sha256", serverSeed)
    .update(String(nonce))
    .digest("hex");

  const h = parseInt(hmac.slice(0, 13), 16);
  const e = Math.pow(2, 52);

  // %5 house edge
  if (h % 20 === 0) return 1.0;

  const crash = (e / (e - h)) * 0.95;
  return Math.min(MAX_CRASH_POINT, Math.max(1, Math.floor(crash * 100) / 100));
}

export function verifyCrashPoint(serverSeed: string, nonce: number) {
  return generateCrashPoint(serverSeed, nonce);
}


export function verifyProvablyFair(input: {
  serverSeed: string;
  nonce: number;
  expectedHash?: string;
  expectedCrash?: number;
}) {
  const computedHash = hashServerSeed(input.serverSeed);
  const computedCrash = verifyCrashPoint(input.serverSeed, input.nonce);

  return {
    computedHash,
    computedCrash,
    hashMatches: typeof input.expectedHash === "string" ? computedHash === input.expectedHash : undefined,
    crashMatches:
      typeof input.expectedCrash === "number" && Number.isFinite(input.expectedCrash)
        ? computedCrash === input.expectedCrash
        : undefined,
  };
}
