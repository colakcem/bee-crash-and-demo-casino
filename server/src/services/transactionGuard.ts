import { hasSuccessfulTransaction, appendJournalEntry } from "./transactionJournal";

export function guardTransaction(
  transactionId: string,
  type: string
) {
  const normalizedTransactionId = String(transactionId ?? "").trim();
  if (!normalizedTransactionId) return;

  if (hasSuccessfulTransaction(normalizedTransactionId)) {
    appendJournalEntry({
      type: "TRANSACTION_DUPLICATE",
      status: "FAILED",
      source: "SYSTEM",
      transactionId: normalizedTransactionId,
      message: `Duplicate transaction blocked (${type})`
    });

    throw new Error(`Duplicate transaction ${normalizedTransactionId}`);
  }
}
