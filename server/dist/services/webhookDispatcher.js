"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dispatchWebhook = dispatchWebhook;
const auditTrail_1 = require("./auditTrail");
const transactionJournal_1 = require("./transactionJournal");
const signature_1 = require("../signature");
async function dispatchWebhook(url, secret, payload) {
    (0, transactionJournal_1.appendJournalEntry)({
        type: "CALLBACK_QUEUED",
        status: "PENDING",
        source: "WEBHOOK",
        playerId: payload.playerId,
        sessionId: payload.sessionId,
        roundId: payload.roundId,
        transactionId: payload.transactionId,
        amount: payload.amount,
        currency: payload.currency,
        message: `Webhook queued for ${payload.event}`,
        meta: { url, event: payload.event },
    });
    (0, auditTrail_1.appendAuditEntry)({
        action: "CALLBACK_ATTEMPT",
        actor: "SYSTEM",
        result: "SUCCESS",
        playerId: payload.playerId,
        sessionId: payload.sessionId,
        transactionId: payload.transactionId,
        roundId: payload.roundId,
        endpoint: url,
        details: { event: payload.event },
    });
    const signed = (0, signature_1.signPayload)(payload, secret);
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-operator-timestamp": signed.timestamp,
                "x-operator-signature": signed.signature,
            },
            body: JSON.stringify(payload),
        });
        const text = await response.text();
        if (!response.ok) {
            (0, transactionJournal_1.appendJournalEntry)({
                type: "CALLBACK_FAILED",
                status: "FAILED",
                source: "WEBHOOK",
                playerId: payload.playerId,
                sessionId: payload.sessionId,
                roundId: payload.roundId,
                transactionId: payload.transactionId,
                amount: payload.amount,
                currency: payload.currency,
                message: `Webhook failed with status ${response.status}`,
                meta: { url, responseBody: text },
            });
            (0, auditTrail_1.appendAuditEntry)({
                action: "CALLBACK_RESULT",
                actor: "SYSTEM",
                result: "FAILED",
                playerId: payload.playerId,
                sessionId: payload.sessionId,
                transactionId: payload.transactionId,
                roundId: payload.roundId,
                endpoint: url,
                details: { status: response.status, body: text },
            });
            return { ok: false, status: response.status, body: text };
        }
        (0, transactionJournal_1.appendJournalEntry)({
            type: "CALLBACK_SENT",
            status: "SUCCESS",
            source: "WEBHOOK",
            playerId: payload.playerId,
            sessionId: payload.sessionId,
            roundId: payload.roundId,
            transactionId: payload.transactionId,
            amount: payload.amount,
            currency: payload.currency,
            message: `Webhook sent for ${payload.event}`,
            meta: { url, responseBody: text },
        });
        (0, auditTrail_1.appendAuditEntry)({
            action: "CALLBACK_RESULT",
            actor: "SYSTEM",
            result: "SUCCESS",
            playerId: payload.playerId,
            sessionId: payload.sessionId,
            transactionId: payload.transactionId,
            roundId: payload.roundId,
            endpoint: url,
            details: { status: response.status, body: text },
        });
        return { ok: true, status: response.status, body: text };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "Unknown webhook error";
        (0, transactionJournal_1.appendJournalEntry)({
            type: "CALLBACK_FAILED",
            status: "FAILED",
            source: "WEBHOOK",
            playerId: payload.playerId,
            sessionId: payload.sessionId,
            roundId: payload.roundId,
            transactionId: payload.transactionId,
            amount: payload.amount,
            currency: payload.currency,
            message,
            meta: { url },
        });
        (0, auditTrail_1.appendAuditEntry)({
            action: "CALLBACK_RESULT",
            actor: "SYSTEM",
            result: "FAILED",
            playerId: payload.playerId,
            sessionId: payload.sessionId,
            transactionId: payload.transactionId,
            roundId: payload.roundId,
            endpoint: url,
            details: { error: message },
        });
        return { ok: false, body: message };
    }
}
