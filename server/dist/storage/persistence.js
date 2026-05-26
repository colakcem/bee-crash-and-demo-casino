"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPersistence = createPersistence;
exports.getPersistence = getPersistence;
const filePersistence_1 = require("./filePersistence");
let persistence = null;
function createPersistence() {
    if (!persistence) {
        persistence = new filePersistence_1.FilePersistence();
    }
    return persistence;
}
function getPersistence() {
    if (!persistence) {
        throw new Error("Persistence not initialized");
    }
    return persistence;
}
