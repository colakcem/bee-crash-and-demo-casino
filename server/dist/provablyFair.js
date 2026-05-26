"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_CRASH_POINT = void 0;
exports.generateServerSeed = generateServerSeed;
exports.hashServerSeed = hashServerSeed;
exports.generateCrashPoint = generateCrashPoint;
exports.verifyCrashPoint = verifyCrashPoint;
exports.verifyProvablyFair = verifyProvablyFair;
const crypto_1 = __importDefault(require("crypto"));
function generateServerSeed() {
    return crypto_1.default.randomBytes(32).toString("hex");
}
function hashServerSeed(seed) {
    return crypto_1.default.createHash("sha256").update(seed).digest("hex");
}
exports.MAX_CRASH_POINT = 1000;
function generateCrashPoint(serverSeed, nonce) {
    const hmac = crypto_1.default
        .createHmac("sha256", serverSeed)
        .update(String(nonce))
        .digest("hex");
    const h = parseInt(hmac.slice(0, 13), 16);
    const e = Math.pow(2, 52);
    // %5 house edge
    if (h % 20 === 0)
        return 1.0;
    const crash = (e / (e - h)) * 0.95;
    return Math.min(exports.MAX_CRASH_POINT, Math.max(1, Math.floor(crash * 100) / 100));
}
function verifyCrashPoint(serverSeed, nonce) {
    return generateCrashPoint(serverSeed, nonce);
}
function verifyProvablyFair(input) {
    const computedHash = hashServerSeed(input.serverSeed);
    const computedCrash = verifyCrashPoint(input.serverSeed, input.nonce);
    return {
        computedHash,
        computedCrash,
        hashMatches: typeof input.expectedHash === "string" ? computedHash === input.expectedHash : undefined,
        crashMatches: typeof input.expectedCrash === "number" && Number.isFinite(input.expectedCrash)
            ? computedCrash === input.expectedCrash
            : undefined,
    };
}
