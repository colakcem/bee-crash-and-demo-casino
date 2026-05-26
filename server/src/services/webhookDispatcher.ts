import { appendAuditEntry } from "./auditTrail";
import { appendJournalEntry } from "./transactionJournal";
import { signPayload } from "../signature";

export interface WebhookPayload {
  event: "ROUND_COMPLETED" | "BET_ACCEPTED" | "WIN_SETTLED" | "REFUND_ISSUED";
  playerId: string;
  sessionId: string;
  roundId?: string;
  transactionId: string;
  amount?: number;
  currency?: string;
  timestamp: string;
  meta?: Record<string, unknown>;
}

export async function dispatchWebhook(
  url: string,
  secret: string,
  payload: WebhookPayload
): Promise<{ ok: boolean; status?: number; body?: string }> {
  appendJournalEntry({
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

  appendAuditEntry({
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

  const signed = signPayload(payload, secret);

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
      appendJournalEntry({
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

      appendAuditEntry({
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

    appendJournalEntry({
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

    appendAuditEntry({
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
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown webhook error";

    appendJournalEntry({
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

    appendAuditEntry({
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