import fs from "node:fs/promises";
import { runWalletReplacement } from "../address-book/wallet-replacement.service.js";
import path from "node:path";
import { env } from "../../config/env.js";
import { findUserById } from "../auth/auth.repository.js";
import { verifyPassword } from "../auth/password.service.js";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "../../shared/crypto.js";
import { deleteSetting, getSetting, saveSetting } from "../settings/settings.repository.js";
import { beginMinimaOperation, endMinimaOperation } from "./minima-monitoring.js";
import { runMinimaPathCommand } from "./minima.rpc.js";
import { getMinimaConfig } from "./minima.service.js";
import { reserveMinimaMutation } from "./minima-resync.service.js";

export class MinimaBackupError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Same re-auth pattern as updateConsoleWhitelist (minima-console.service.ts) — backup
// files can contain key material, so download/restore/password changes require
// re-entering the current admin credential, not just an active session.
export async function verifyCurrentPassword(userId: string | undefined, currentPassword: string) {
  if (!userId) throw new MinimaBackupError("Unauthorized", 401);
  const user = findUserById(userId);
  if (!user) throw new MinimaBackupError("User not found", 404);
  const valid = await verifyPassword(currentPassword, user.password);
  if (!valid) throw new MinimaBackupError("Invalid current credential", 401);
}

// The folder shared with the node — on the Pi the backend<->minima volume (docker-compose.yml,
// `${MINIMA_DATA_DIR:-./minima}/backups:/minima-backups`). Minima resolves `backups/` in the RPC
// commands below against its working directory, which is this same folder's parent.
const backupsRoot = path.resolve(env.minimaBackupsDir);
const autoBackupSetting = "minima_auto_backup_enabled";
const backupPasswordSetting = "minima_backup_password_enc";

// Minima's own built-in `backup auto:true` scheduler is not used (see docs/plans —
// its recurring runs always use Minima's hardcoded default password and always land
// outside any folder we can see, with no configurable path or password). Instead we run
// our own scheduler (minima-backup-scheduler.service.ts) against one admin-chosen
// password, set once and reused for every backup — manual or auto.
export function hasBackupPassword() {
  return Boolean(getSetting(backupPasswordSetting));
}

// The node splits commands at `;` even inside quotes, and `"` ends the quoted value, so either
// would silently cut the password short.
function assertBackupPasswordUsable(password: string) {
  if (/[;"]/.test(password)) {
    throw new MinimaBackupError('The backup password can\'t contain ; or ". Choose a different password.', 400);
  }
}

export function setBackupPassword(password: string) {
  const trimmed = password.trim();
  if (!trimmed) throw new MinimaBackupError("Backup password is required", 400);
  assertBackupPasswordUsable(trimmed);
  saveSetting(backupPasswordSetting, JSON.stringify(encryptSecret(trimmed)));
}

export function clearBackupPassword() {
  deleteSetting(backupPasswordSetting);
  saveSetting(autoBackupSetting, "false");
}

function getBackupPassword(): string {
  const stored = getSetting(backupPasswordSetting);
  if (!stored) return "";
  try {
    return decryptSecret(JSON.parse(stored) as EncryptedSecret);
  } catch {
    return "";
  }
}

// One rolling list regardless of trigger source — every backup uses the same admin-chosen
// password, so all of them are equally downloadable/restorable. Oldest is pruned once the
// cap is exceeded, same as the old auto-only list did.
const MAX_BACKUPS = 20;

export type MinimaBackupEntry = {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
};

async function ensureBackupsRoot() {
  await fs.mkdir(backupsRoot, { recursive: true });
}

// Resolve-then-realpath containment check, applied here as
// defense in depth even though backupsRoot is a fixed, non-configurable path.
async function resolveBackupPath(fileName: string) {
  if (!fileName || fileName !== path.basename(fileName)) {
    const error = new Error("Invalid backup file name") as NodeJS.ErrnoException;
    error.code = "OUTSIDE_ROOT";
    throw error;
  }

  const absolutePath = path.resolve(backupsRoot, fileName);
  if (absolutePath !== backupsRoot && !absolutePath.startsWith(`${backupsRoot}${path.sep}`)) {
    const error = new Error("Path is outside the allowed directory") as NodeJS.ErrnoException;
    error.code = "OUTSIDE_ROOT";
    throw error;
  }

  await ensureBackupsRoot();
  const rootRealPath = await fs.realpath(backupsRoot);
  const targetRealPath = await fs.realpath(absolutePath).catch(() => absolutePath);
  if (targetRealPath !== rootRealPath && !targetRealPath.startsWith(`${rootRealPath}${path.sep}`)) {
    const error = new Error("Path is outside the allowed directory") as NodeJS.ErrnoException;
    error.code = "OUTSIDE_ROOT";
    throw error;
  }

  return absolutePath;
}

function backupFileName(auto: boolean) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return auto ? `minima-auto-${stamp}.bak` : `minima-manual-${stamp}.bak`;
}

export async function listBackups(): Promise<MinimaBackupEntry[]> {
  await ensureBackupsRoot();
  const entries = await fs.readdir(backupsRoot, { withFileTypes: true });
  const all = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".bak"))
      .map(async (entry) => {
        const stat = await fs.stat(path.join(backupsRoot, entry.name));
        return { fileName: entry.name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
      })
  );
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getBackupFilePath(fileName: string) {
  const absolutePath = await resolveBackupPath(fileName);
  await fs.access(absolutePath);
  return absolutePath;
}

// Never spread the RPC result outward — its `command` carries the password in plaintext.
export type MinimaBackupCreateResult = {
  ok: boolean;
  status: number;
  fileName: string;
  auto: boolean;
  sizeBytes: number | null;
  createdAt: string | null;
  error: string | null;
};

export type MinimaBackupRestoreResult = {
  ok: boolean;
  status: number;
  fileName: string;
};

function describeBackupRefusal(body: unknown, password: string): string {
  const { error, message } = (body ?? {}) as { error?: unknown; message?: unknown };
  const reason = typeof error === "string" ? error : typeof message === "string" ? message : "";
  if (/wait for all your keys/i.test(reason)) return "Your node is still creating its keys. Try again in about 5 minutes.";
  if (!reason) return "Minima did not create the backup.";
  return `Minima did not create the backup: ${reason.split(password).join("[redacted]")}`;
}

export async function createBackup({ auto = false }: { auto?: boolean } = {}): Promise<MinimaBackupCreateResult> {
  const release = reserveMinimaMutation();
  try {
    const password = getBackupPassword();
    if (!password) {
      throw new MinimaBackupError("Set a backup password before creating a backup.", 400);
    }
    assertBackupPasswordUsable(password);

    const fileName = backupFileName(auto);
    const command = `backup file:backups/${fileName} password:"${password}"`;
    beginMinimaOperation("backup");
    try {
      const result = await runMinimaPathCommand(command, 60000);

      const existing = await listBackups();
      if (existing.length > MAX_BACKUPS) {
        const oldest = existing[existing.length - 1];
        if (oldest) await deleteBackup(oldest.fileName).catch(() => undefined);
      }

      const written = existing.find((entry) => entry.fileName === fileName);
      const accepted = result.ok && (result.body as { status?: unknown } | null)?.status === true;
      const error = !accepted
        ? describeBackupRefusal(result.body, password)
        : !written ? "Minima reported success but no backup file was written." : null;
      if (error) endMinimaOperation();
      return {
        ok: error === null,
        status: result.status,
        fileName,
        auto,
        sizeBytes: written?.sizeBytes ?? null,
        createdAt: written?.createdAt ?? null,
        error
      };
    } catch (error) {
      endMinimaOperation();
      throw error;
    }
  } finally {
    release();
  }
}

export async function restoreBackup({ fileName, password }: { fileName: string; password?: string }): Promise<MinimaBackupRestoreResult> {
  const release = reserveMinimaMutation();
  try {
    const absolutePath = await resolveBackupPath(fileName);
    await fs.access(absolutePath);
    const { megammrHost } = getMinimaConfig();
    // Explicit password wins (needed for an uploaded/foreign .bak with an unknown history);
    // otherwise fall back to our own stored password, since that's what protects every
    // backup this service itself created.
    const trimmed = password?.trim() || getBackupPassword();
    assertBackupPasswordUsable(trimmed);
    const passwordArg = trimmed ? ` password:"${trimmed}"` : "";
    const command = `restoresync file:backups/${fileName} host:${megammrHost}${passwordArg}`;
    beginMinimaOperation("restore");
    try {
      // Same reason as createBackup — the command carries the password.
      const result = await runWalletReplacement(() => runMinimaPathCommand(command, 60000));
      const body = result.body as { status?: unknown } | null;
      return { ok: result.ok && body?.status === true, status: result.status, fileName };
    } catch (error) {
      endMinimaOperation();
      throw error;
    }
  } finally {
    release();
  }
}

export async function deleteBackup(fileName: string) {
  const absolutePath = await resolveBackupPath(fileName);
  await fs.unlink(absolutePath);
}

// Moves an uploaded restore file (multer tmpdir) into the shared backups dir. Uses
// copyFile+rm instead of rename since the tmp upload dir and /minima-backups are on
// different mounts (rename across filesystems fails with EXDEV).
export async function saveUploadedBackup(tmpFilePath: string, originalName: string) {
  await ensureBackupsRoot();
  const baseName = path.basename(originalName) || "uploaded.bak";
  const safeName = baseName.endsWith(".bak") ? baseName : `${baseName}.bak`;
  const fileName = `${Date.now()}-${safeName.replace(/[^a-zA-Z0-9_.-]/g, "_")}`;
  const destPath = await resolveBackupPath(fileName);
  await fs.copyFile(tmpFilePath, destPath);
  await fs.rm(tmpFilePath, { force: true });
  return fileName;
}

export function getAutoBackupEnabled() {
  return getSetting(autoBackupSetting) === "true";
}

export function setAutoBackupEnabled(enabled: boolean) {
  if (enabled && !hasBackupPassword()) {
    throw new MinimaBackupError("Set a backup password before enabling automatic backups.", 400);
  }
  saveSetting(autoBackupSetting, enabled ? "true" : "false");
  return { autoBackupEnabled: enabled };
}
