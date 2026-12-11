import crypto from "node:crypto";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { env } from "../config/env.js";

export type EncryptedSecret = {
  iv: string;
  tag: string;
  value: string;
};

type Sha3Hasher = { update(chunk: Uint8Array): void; digestHex(): string };

// Electron's Node is built on BoringSSL, which has no SHA3; the desktop backend falls back to @noble/hashes (ADR 0050).
const nativeSha3Available = crypto.getHashes().includes("sha3-256");

export function createSha3Hasher(): Sha3Hasher {
  if (nativeSha3Available) {
    const hash = crypto.createHash("sha3-256");
    return { update: (chunk) => void hash.update(chunk), digestHex: () => hash.digest("hex") };
  }
  const hash = sha3_256.create();
  return { update: (chunk) => void hash.update(chunk), digestHex: () => Buffer.from(hash.digest()).toString("hex") };
}

export function sha3HashHex(bytesOrString: string | Buffer) {
  const hasher = createSha3Hasher();
  hasher.update(typeof bytesOrString === "string" ? Buffer.from(bytesOrString, "utf8") : bytesOrString);
  return hasher.digestHex();
}

export function sha256Hex(bytesOrString: string | Buffer) {
  return crypto.createHash("sha256").update(bytesOrString).digest("hex");
}

function encryptionKey() {
  return crypto.createHash("sha256").update(env.appSecret).digest();
}

export function encryptSecret(value: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);

  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    value: encrypted.toString("base64")
  };
}

export function decryptSecret(secret: EncryptedSecret) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(secret.iv, "base64"));
  decipher.setAuthTag(Buffer.from(secret.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(secret.value, "base64")), decipher.final()]).toString("utf8");
}
