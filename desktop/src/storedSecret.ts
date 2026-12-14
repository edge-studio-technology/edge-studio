import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";

/**
 * Returns a random secret that the app generates on first launch and keeps encrypted with the OS credential store
 * (DPAPI on Windows, Keychain on macOS). Used for the backend's APP_SECRET and the Minima RPC password.
 */
export function loadOrCreateStoredSecret(userDataDir: string, name: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`The operating system's credential store is not available to protect ${name}.`);
  }

  const secretFile = path.join(userDataDir, `${name}.bin`);
  if (fs.existsSync(secretFile)) {
    return safeStorage.decryptString(fs.readFileSync(secretFile));
  }

  const secret = randomBytes(32).toString("hex");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(secretFile, safeStorage.encryptString(secret), { mode: 0o600 });
  return secret;
}
