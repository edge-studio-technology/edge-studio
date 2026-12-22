import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

type FakeEntry = { size: number; mtime: Date; kind: "file" | "dir" };

const { fsState, fsMock } = vi.hoisted(() => {
  const state = new Map<string, FakeEntry>();

  function baseName(p: string) {
    return p.split(/[\\/]/).pop() ?? p;
  }
  function enoent() {
    const err = new Error("ENOENT") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    return err;
  }

  const mock = {
    mkdir: vi.fn(async () => undefined),
    readdir: vi.fn(async () =>
      Array.from(state.entries()).map(([name, entry]) => ({
        name,
        isFile: () => entry.kind === "file",
        isDirectory: () => entry.kind === "dir"
      }))
    ),
    stat: vi.fn(async (p: string) => {
      const entry = state.get(baseName(p));
      if (!entry) throw enoent();
      return { size: entry.size, mtime: entry.mtime };
    }),
    realpath: vi.fn(async (p: string) => p),
    access: vi.fn(async (p: string) => {
      const name = baseName(p);
      if (name === "minima-backups" || state.has(name)) return undefined;
      throw enoent();
    }),
    unlink: vi.fn(async (p: string) => {
      if (!state.delete(baseName(p))) throw enoent();
    }),
    copyFile: vi.fn(async (_src: string, dest: string) => {
      state.set(baseName(dest), { size: 42, mtime: new Date(), kind: "file" });
    }),
    rm: vi.fn(async (_p: string) => undefined)
  };

  return { fsState: state, fsMock: mock };
});

vi.mock("node:fs/promises", () => ({ default: fsMock }));

const { runMinimaPathCommandMock, getMinimaConfigMock } = vi.hoisted(() => ({
  runMinimaPathCommandMock: vi.fn(),
  getMinimaConfigMock: vi.fn()
}));

vi.mock("../../../src/features/minima/minima.rpc.js", () => ({
  runMinimaPathCommand: runMinimaPathCommandMock
}));

vi.mock("../../../src/features/minima/minima.service.js", () => ({
  getMinimaConfig: getMinimaConfigMock
}));

let teardown: () => void;
let db: import("better-sqlite3").Database;
let backupService: typeof import("../../../src/features/minima/minima-backup.service.js");
let monitoring: typeof import("../../../src/features/minima/minima-monitoring.js");
let userId: string;
const PASSWORD = "Abcdef1!";

// The finding: runMinimaPathCommand's result carries the full command and the URL built
// from it, both of which contain the backup password. These helpers reproduce that envelope
// so the assertions prove the service does not forward it, rather than assuming it cannot.
const BACKUP_SECRET = "leak-me-not-9000";

function leakyRpcResult(command: string) {
  const source = `http://minima:9005/${encodeURIComponent(command)}`;
  return { ok: true, status: 200, source, command, body: { status: true, params: { command } } };
}

function assertNoBackupSecret(value: unknown) {
  const serialized = JSON.stringify(value);
  assert.equal(serialized.includes(BACKUP_SECRET), false, `plaintext backup password in ${serialized}`);
  assert.equal(serialized.includes(encodeURIComponent(BACKUP_SECRET)), false, `encoded backup password in ${serialized}`);
}

function seedBackup(name: string, createdAt: string) {
  fsState.set(name, { size: 100, mtime: new Date(createdAt), kind: "file" });
}

beforeAll(async () => {
  const testDb = await setupTestDatabase();
  db = testDb.db;
  teardown = testDb.teardown;

  const { hashPassword } = await import("../../../src/features/auth/password.service.js");
  const { createUser } = await import("../../../src/features/auth/auth.repository.js");
  backupService = await import("../../../src/features/minima/minima-backup.service.js");
  monitoring = await import("../../../src/features/minima/minima-monitoring.js");

  const passwordHash = await hashPassword(PASSWORD);
  userId = createUser({
    username: "admin",
    passwordHash,
    credentialType: "password"
  });
});

afterAll(() => {
  teardown();
});

beforeEach(() => {
  fsState.clear();
  db.prepare("DELETE FROM settings WHERE key='address_book_local_wallet_verification'").run();
  db.prepare("DELETE FROM settings WHERE key IN ('minima_backup_password_enc', 'minima_auto_backup_enabled')").run();
  for (const fn of Object.values(fsMock)) fn.mockClear();
  runMinimaPathCommandMock.mockReset();
  getMinimaConfigMock.mockReset();
  getMinimaConfigMock.mockReturnValue({ megammrHost: "megammr.minima.global:9001", megammrHostSource: "default" });
});

describe("verifyCurrentPassword", () => {
  it("throws 401 with no userId", async () => {
    await assert.rejects(
      () => backupService.verifyCurrentPassword(undefined, PASSWORD),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 401
    );
  });

  it("throws 404 for an unknown user", async () => {
    await assert.rejects(
      () => backupService.verifyCurrentPassword("no-such-user", PASSWORD),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 404
    );
  });

  it("throws 401 for the wrong password", async () => {
    await assert.rejects(
      () => backupService.verifyCurrentPassword(userId, "wrong-password"),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 401
    );
  });

  it("resolves for the correct password", async () => {
    await assert.doesNotReject(() => backupService.verifyCurrentPassword(userId, PASSWORD));
  });
});

describe("backup password + auto-backup setting", () => {
  it("rejects an empty backup password", () => {
    assert.throws(
      () => backupService.setBackupPassword("   "),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400
    );
  });

  it.each(["Abc123;def", 'Abc"123'])("rejects a backup password containing ; or \" (%s)", (password) => {
    assert.throws(
      () => backupService.setBackupPassword(password),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400 && /;|"/.test(error.message)
    );
    assert.equal(backupService.hasBackupPassword(), false);
  });

  it("stores and reports a backup password", () => {
    assert.equal(backupService.hasBackupPassword(), false);
    backupService.setBackupPassword("super-secret");
    assert.equal(backupService.hasBackupPassword(), true);
  });

  it("clearing the password also disables automatic backups", () => {
    backupService.setBackupPassword("super-secret");
    backupService.setAutoBackupEnabled(true);
    assert.equal(backupService.getAutoBackupEnabled(), true);

    backupService.clearBackupPassword();

    assert.equal(backupService.hasBackupPassword(), false);
    assert.equal(backupService.getAutoBackupEnabled(), false);
  });

  it("refuses to enable automatic backups without a stored password", () => {
    assert.throws(
      () => backupService.setAutoBackupEnabled(true),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400
    );
  });
});

describe("listBackups / getBackupFilePath / deleteBackup", () => {
  it("returns an empty list when nothing exists", async () => {
    assert.deepEqual(await backupService.listBackups(), []);
  });

  it("lists only .bak files, newest first, ignoring directories and other extensions", async () => {
    seedBackup("minima-auto-2026-01-01T00-00-00-000Z.bak", "2026-01-01T00:00:00.000Z");
    seedBackup("minima-manual-2026-01-03T00-00-00-000Z.bak", "2026-01-03T00:00:00.000Z");
    fsState.set("notes.txt", { size: 1, mtime: new Date(), kind: "file" });
    fsState.set("some-dir", { size: 0, mtime: new Date(), kind: "dir" });

    const backups = await backupService.listBackups();

    assert.deepEqual(
      backups.map((b) => b.fileName),
      ["minima-manual-2026-01-03T00-00-00-000Z.bak", "minima-auto-2026-01-01T00-00-00-000Z.bak"]
    );
  });

  it("getBackupFilePath resolves an existing file and rejects a missing one", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    const filePath = await backupService.getBackupFilePath("minima-manual-1.bak");
    assert.ok(filePath.endsWith("minima-manual-1.bak"));

    await assert.rejects(() => backupService.getBackupFilePath("does-not-exist.bak"));
  });

  it("rejects a path-traversal file name before touching the filesystem", async () => {
    await assert.rejects(
      () => backupService.getBackupFilePath("../etc/passwd"),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "OUTSIDE_ROOT"
    );
    assert.equal(fsMock.access.mock.calls.length, 0);
  });

  it("deleteBackup removes an existing file and rejects a missing one", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    await backupService.deleteBackup("minima-manual-1.bak");
    assert.equal(fsState.has("minima-manual-1.bak"), false);

    await assert.rejects(() => backupService.deleteBackup("minima-manual-1.bak"));
  });
});

describe("createBackup", () => {
  it("excludes resync during pending backup RPC even after the display marker clears", async () => {
    const resync = await import("../../../src/features/minima/minima-resync.service.js");
    backupService.setBackupPassword(BACKUP_SECRET);
    let finish!: (value: ReturnType<typeof leakyRpcResult>) => void;
    runMinimaPathCommandMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = backupService.createBackup();
    monitoring.endMinimaOperation();
    assert.throws(() => resync.startMinimaResync("host:9001"), /already active/);
    assert.equal(runMinimaPathCommandMock.mock.calls.length, 1);
    finish(leakyRpcResult("backup"));
    await pending;
  });

  it("refuses to run without a stored backup password", async () => {
    await assert.rejects(
      () => backupService.createBackup(),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400
    );
  });

  it("runs the backup command, leaves the operation marked in-progress on success", async () => {
    backupService.setBackupPassword("super-secret");
    runMinimaPathCommandMock.mockImplementation(async (command: string) => {
      seedBackup(/file:backups\/(\S+)/.exec(command)?.[1] ?? "", "2026-02-02T00:00:00.000Z");
      return { ok: true, status: 200, source: "rpc", command: "backup", body: { status: true } };
    });

    const result = await backupService.createBackup({ auto: true });

    const command = runMinimaPathCommandMock.mock.calls[0][0] as string;
    assert.ok(command.startsWith("backup file:backups/minima-auto-"));
    assert.ok(command.includes('password:"super-secret"'));
    assert.equal(result.auto, true);
    assert.equal(monitoring.isMinimaOperationInProgress(), true);
    monitoring.endMinimaOperation();
  });

  it("clears the in-progress operation and rethrows when the RPC call fails", async () => {
    backupService.setBackupPassword("super-secret");
    runMinimaPathCommandMock.mockRejectedValue(new Error("rpc timeout"));

    await assert.rejects(() => backupService.createBackup());
    assert.equal(monitoring.isMinimaOperationInProgress(), false);
  });

  it("returns a purpose-built DTO that never carries the RPC command or source", async () => {
    backupService.setBackupPassword(BACKUP_SECRET);
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    runMinimaPathCommandMock.mockImplementation(async (command: string) => leakyRpcResult(command));

    const result = await backupService.createBackup();

    assert.deepEqual(Object.keys(result).sort(), ["auto", "createdAt", "error", "fileName", "ok", "sizeBytes", "status"]);
    assertNoBackupSecret(result);
    monitoring.endMinimaOperation();
  });

  it("reports the written file's size and created-at, and fails when the node wrote no file", async () => {
    backupService.setBackupPassword(BACKUP_SECRET);
    runMinimaPathCommandMock.mockImplementation(async (command: string) => {
      const fileName = /file:backups\/(\S+)/.exec(command)?.[1] ?? "";
      seedBackup(fileName, "2026-02-02T00:00:00.000Z");
      return leakyRpcResult(command);
    });

    const written = await backupService.createBackup();
    assert.equal(written.ok, true);
    assert.equal(written.error, null);
    assert.equal(written.sizeBytes, 100);
    assert.equal(written.createdAt, "2026-02-02T00:00:00.000Z");
    monitoring.endMinimaOperation();

    fsState.clear();
    runMinimaPathCommandMock.mockImplementation(async (command: string) => leakyRpcResult(command));
    const missing = await backupService.createBackup();
    assert.equal(missing.ok, false);
    assert.match(missing.error ?? "", /no backup file/i);
    assert.equal(missing.sizeBytes, null);
    assert.equal(missing.createdAt, null);
    assert.equal(monitoring.isMinimaOperationInProgress(), false);
  });

  it("fails with a friendly reason when the node answers HTTP 200 with status false while creating keys", async () => {
    backupService.setBackupPassword(BACKUP_SECRET);
    runMinimaPathCommandMock.mockImplementation(async (command: string) => ({
      ...leakyRpcResult(command),
      body: { command: "backup", status: false, error: "Please wait for ALL your keys to be created. This can take 5 mins. Currently (4/8)" }
    }));

    const result = await backupService.createBackup();

    assert.equal(result.ok, false);
    assert.equal(result.error, "Your node is still creating its keys. Try again in about 5 minutes.");
    assert.equal(monitoring.isMinimaOperationInProgress(), false);
  });

  it("passes on any other node refusal without the backup password", async () => {
    backupService.setBackupPassword(BACKUP_SECRET);
    runMinimaPathCommandMock.mockImplementation(async (command: string) => ({
      ...leakyRpcResult(command),
      body: { status: false, error: `Invalid param password:${BACKUP_SECRET}` }
    }));

    const result = await backupService.createBackup();

    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /^Minima did not create the backup: Invalid param/);
    assertNoBackupSecret(result);
  });

  it("refuses to back up with a stored password containing ; that predates the check", async () => {
    const { encryptSecret } = await import("../../../src/shared/crypto.js");
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('minima_backup_password_enc', ?)").run(JSON.stringify(encryptSecret("Abc123;def")));

    await assert.rejects(
      () => backupService.createBackup(),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400
    );
    assert.equal(runMinimaPathCommandMock.mock.calls.length, 0);
  });

  it("prunes the oldest backup once the list exceeds MAX_BACKUPS", async () => {
    backupService.setBackupPassword("super-secret");
    for (let i = 0; i < 21; i++) {
      seedBackup(`minima-auto-2026-01-${String(i + 1).padStart(2, "0")}T00-00-00-000Z.bak`, `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`);
    }
    runMinimaPathCommandMock.mockResolvedValue({ ok: true, status: 200, source: "rpc", command: "backup", body: {} });

    await backupService.createBackup({ auto: true });

    assert.equal(fsMock.unlink.mock.calls.length, 1);
    assert.equal(fsState.has("minima-auto-2026-01-01T00-00-00-000Z.bak"), false);
  });
});

describe("restoreBackup", () => {
  it("excludes resync during restore file checks before dispatch", async () => {
    const resync = await import("../../../src/features/minima/minima-resync.service.js");
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    runMinimaPathCommandMock.mockResolvedValue(leakyRpcResult("restoresync"));
    const pending = backupService.restoreBackup({ fileName: "minima-manual-1.bak" });
    assert.throws(() => resync.startMinimaResync("host:9001"), /already active/);
    assert.equal(runMinimaPathCommandMock.mock.calls.length, 0);
    await pending;
  });

  it("protects the managed recipient before restore dispatch and rejects RPC-level failure", async () => {
    const repo = await import("../../../src/features/address-book/address-book.repository.js");
    const local = repo.ensureLocalAddressBookEntry(["0x01"])!.entry;
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    runMinimaPathCommandMock.mockImplementation(async () => {
      assert.throws(() => repo.getAddressBookPaymentRecipient(local.id), /awaiting/);
      return { ok: true, status: 200, body: { status: false } };
    });
    assert.equal((await backupService.restoreBackup({ fileName: "minima-manual-1.bak" })).ok, false);
    assert.equal(repo.getLocalAddressBookEntry()!.isLocalDevicePending, true);
    monitoring.endMinimaOperation();
  });

  it("rejects a missing backup file", async () => {
    const repo = await import("../../../src/features/address-book/address-book.repository.js");
    await assert.rejects(() => backupService.restoreBackup({ fileName: "missing.bak" }));
    assert.equal(repo.getLocalWalletVerificationRevision(), "");
  });

  it("refuses a typed restore password containing ; without calling the node", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    await assert.rejects(
      () => backupService.restoreBackup({ fileName: "minima-manual-1.bak", password: "Abc123;def" }),
      (error: unknown) => error instanceof backupService.MinimaBackupError && error.status === 400
    );
    assert.equal(runMinimaPathCommandMock.mock.calls.length, 0);
  });

  it("uses an explicit password over the stored one", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    backupService.setBackupPassword("stored-secret");
    runMinimaPathCommandMock.mockResolvedValue({ ok: true, status: 200, source: "rpc", command: "restoresync", body: {} });

    await backupService.restoreBackup({ fileName: "minima-manual-1.bak", password: "explicit-secret" });

    const command = runMinimaPathCommandMock.mock.calls[0][0] as string;
    assert.ok(command.includes('password:"explicit-secret"'));
    assert.ok(command.includes("host:megammr.minima.global:9001"));
    monitoring.endMinimaOperation();
  });

  it("falls back to the stored password when none is passed", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    backupService.setBackupPassword("stored-secret");
    runMinimaPathCommandMock.mockResolvedValue({ ok: true, status: 200, source: "rpc", command: "restoresync", body: {} });

    await backupService.restoreBackup({ fileName: "minima-manual-1.bak" });

    const command = runMinimaPathCommandMock.mock.calls[0][0] as string;
    assert.ok(command.includes('password:"stored-secret"'));
    monitoring.endMinimaOperation();
  });

  it("omits the password argument when neither an explicit nor stored password exists", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    runMinimaPathCommandMock.mockResolvedValue({ ok: true, status: 200, source: "rpc", command: "restoresync", body: {} });

    await backupService.restoreBackup({ fileName: "minima-manual-1.bak" });

    const command = runMinimaPathCommandMock.mock.calls[0][0] as string;
    assert.equal(command.includes("password:"), false);
    monitoring.endMinimaOperation();
  });

  it("returns a purpose-built DTO that never carries the RPC command or source", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    backupService.setBackupPassword(BACKUP_SECRET);
    runMinimaPathCommandMock.mockImplementation(async (command: string) => leakyRpcResult(command));

    const result = await backupService.restoreBackup({ fileName: "minima-manual-1.bak" });

    assert.deepEqual(Object.keys(result).sort(), ["fileName", "ok", "status"]);
    assertNoBackupSecret(result);
    monitoring.endMinimaOperation();
  });

  it("clears the in-progress operation and rethrows when the RPC call fails", async () => {
    seedBackup("minima-manual-1.bak", "2026-01-01T00:00:00.000Z");
    runMinimaPathCommandMock.mockRejectedValue(new Error("rpc timeout"));

    await assert.rejects(() => backupService.restoreBackup({ fileName: "minima-manual-1.bak" }));
    assert.equal(monitoring.isMinimaOperationInProgress(), false);
  });
});

describe("saveUploadedBackup", () => {
  it("keeps a .bak suffix, sanitizes unsafe characters, and cleans up the tmp file", async () => {
    const fileName = await backupService.saveUploadedBackup("/tmp/upload-xyz", "my backup!.bak");

    assert.ok(fileName.endsWith("my_backup_.bak"));
    assert.equal(fsMock.copyFile.mock.calls[0][0], "/tmp/upload-xyz");
    assert.equal(fsMock.rm.mock.calls[0][0], "/tmp/upload-xyz");
    assert.equal(fsState.has(fileName), true);
  });

  it("appends .bak when the original name lacks it", async () => {
    const fileName = await backupService.saveUploadedBackup("/tmp/upload-abc", "restore-me");
    assert.ok(fileName.endsWith("restore-me.bak"));
  });

  it("falls back to uploaded.bak for an empty original name", async () => {
    const fileName = await backupService.saveUploadedBackup("/tmp/upload-def", "");
    assert.ok(fileName.endsWith("uploaded.bak"));
  });
});
