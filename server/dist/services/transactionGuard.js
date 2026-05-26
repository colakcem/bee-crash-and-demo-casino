"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.guardTransaction = guardTransaction;
const transactionJournal_1 = require("./transactionJournal");
function guardTransaction(transactionId, type) {
    const normalizedTransactionId = String(transactionId ?? "").trim();
    if (!normalizedTransactionId)
        return;
    if ((0, transactionJournal_1.hasSuccessfulTransaction)(normalizedTransactionId)) {
        (0, transactionJournal_1.appendJournalEntry)({
            type: "TRANSACTION_DUPLICATE",
            status: "FAILED",
            source: "SYSTEM",
            transactionId: normalizedTransactionId,
            message: `Duplicate transaction blocked (${type})`
        });
        throw new Error(`Duplicate transaction ${normalizedTransactionId}`);
    }
}
