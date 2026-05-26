import { FilePersistence } from "./filePersistence";
import { PersistenceAdapter } from "../types/persistence";

let persistence: PersistenceAdapter | null = null;

export function createPersistence(): PersistenceAdapter {
  if (!persistence) {
    persistence = new FilePersistence();
  }
  return persistence;
}

export function getPersistence(): PersistenceAdapter {
  if (!persistence) {
    throw new Error("Persistence not initialized");
  }
  return persistence;
}
