"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.signOperatorPayload = signOperatorPayload;
exports.verifyOperatorPayloadSignature = verifyOperatorPayloadSignature;
exports.signPayload = signPayload;
exports.verifyPayloadSignature = verifyPayloadSignature;
exports.createSignedHeaders = createSignedHeaders;
const crypto_1 = __importDefault(require("crypto"));
function stableStringify(value) {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map((v) => stableStringify(v)).join(",")}]`;
    const obj = value;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}
function signOperatorPayload(payload, secret, timestamp) {
    const body = stableStringify(payload);
    return crypto_1.default.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}
function verifyOperatorPayloadSignature(params) {
    const { payload, timestamp, signature, secret } = params;
    const maxSkewMs = params.maxSkewMs ?? 1000 * 60 * 5;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts))
        return { ok: false, error: "invalid_timestamp" };
    if (Math.abs(Date.now() - ts) > maxSkewMs)
        return { ok: false, error: "timestamp_out_of_range" };
    const expected = signOperatorPayload(payload, secret, String(timestamp));
    const sigBuf = Buffer.from(String(signature));
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto_1.default.timingSafeEqual(sigBuf, expBuf)) {
        return { ok: false, error: "invalid_signature" };
    }
    return { ok: true };
}
function signPayload(payload, secret, timestamp = String(Date.now())) {
    return {
        timestamp,
        signature: signOperatorPayload(payload, secret, timestamp),
    };
}
function verifyPayloadSignature(params) {
    return verifyOperatorPayloadSignature(params);
}
function createSignedHeaders(payload, secret, timestamp = String(Date.now())) {
    const signed = signPayload(payload, secret, timestamp);
    return {
        "x-operator-timestamp": signed.timestamp,
        "x-operator-signature": signed.signature,
    };
}
