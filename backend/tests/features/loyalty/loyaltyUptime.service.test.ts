import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { setupTestDatabase } from "../../helpers/testDatabase.js";

const tokens = vi.hoisted(() => ({ getValidAccessToken: vi.fn() }));
vi.mock("../../../src/features/integritas-auth/integritas-auth-token-manager.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getValidAccessToken: tokens.getValidAccessToken,
}));

const hardware = vi.hoisted(() => ({ readLoyaltyHardwareId: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyHardwareId.service.js", () => hardware);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const REPORT_FIELDS = ["v", "deviceId", "day", "slots", "up", "bootIds", "appVersion", "configVersion", "nonce", "prev"];

let teardown: () => void;
let db: import("better-sqlite3").Database;
let env: typeof import("../../../src/config/env.js").env;
let uptime: typeof import("../../../src/features/loyalty/loyaltyUptime.service.js");
let repo: typeof import("../../../src/features/loyalty/loyaltyUptime.repository.js");
let deviceId: string;

const fetchMock = vi.fn();
/** Server time is `serverBase + performance.now()`: it follows the monotonic clock, not the device's wall clock. */
let serverBase: number;
let checkins: Array<{ at: number; body: Record<string, unknown>; authorization: string | null; minutesSoFar: number }>;
let reports: Array<Record<string, unknown>>;
let rawReportBodies: string[];
let checkinReply: () => [number, unknown];
let reportReply: (report: Record<string, unknown>) => [number, unknown];

beforeAll(async () => {
  ({ db, teardown } = await setupTestDatabase());
  env = (await import("../../../src/config/env.js")).env;
  uptime = await import("../../../src/features/loyalty/loyaltyUptime.service.js");
  repo = await import("../../../src/features/loyalty/loyaltyUptime.repository.js");
  deviceId = (await import("../../../src/features/integritas-auth/integritas-auth-device-identity.service.js")).getOrCreateDevice().deviceId;
});

afterAll(() => teardown());

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body, headers: new Headers() };
}

const serverNow = () => serverBase + performance.now();
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const countMinutes = () => (db.prepare("SELECT COUNT(*) AS n FROM loyalty_uptime_minutes").get() as { n: number }).n;
const reportStates = () => db.prepare("SELECT day, state, last_error AS lastError, attempts FROM loyalty_uptime_reports ORDER BY day").all();

function startAt(serverIso: string, wallIso = serverIso) {
  vi.setSystemTime(new Date(wallIso));
  serverBase = Date.parse(serverIso) - performance.now();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  for (const table of ["loyalty_uptime_minutes", "loyalty_uptime_boots", "loyalty_uptime_days", "loyalty_uptime_reports"]) db.exec(`DELETE FROM ${table}`);
  env.integritasConnectBaseUrl = "https://ums.example";
  tokens.getValidAccessToken.mockReset();
  tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
  hardware.readLoyaltyHardwareId.mockReset();
  hardware.readLoyaltyHardwareId.mockResolvedValue(undefined);
  checkins = [];
  reports = [];
  rawReportBodies = [];
  let challengeCount = 0;
  checkinReply = () => {
    const now = serverNow();
    challengeCount += 1;
    const day = isoDay(now);
    return [200, { success: true, data: { serverTime: new Date(now).toISOString(), day, challenge: `challenge-${challengeCount}`, nonce: crypto.createHash("md5").update(day).digest("hex") } }];
  };
  reportReply = (report) => [200, { success: true, data: { day: report.day, witnessedWindows: 10, rewardableSlots: 30, validPingDay: false, scoreable: true } }];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === "/api/loyalty/checkin") {
      checkins.push({ at: performance.now(), body, authorization: headers.get("authorization"), minutesSoFar: countMinutes() });
      return reply(...checkinReply());
    }
    if (path === "/api/loyalty/config") return reply(200, { success: true, data: { ver: 3, values: {} } });
    if (path === "/api/loyalty/report") {
      reports.push(body);
      rawReportBodies.push(String(init.body));
      return reply(...reportReply(body));
    }
    throw new Error(`unexpected UMS path ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  uptime.stopLoyaltyUptime();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Records minutes of a UTC day directly, as earlier ticks would have. */
function seedMinutes(day: string, minutes: number[]) {
  for (const minute of minutes) repo.recordUptimeMinute(day, minute);
}

describe("ticks and slots", () => {
  it("Should_RecordOneMinutePerTick_60SecondsApart_TC-FR8-01", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();

    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [601, 602, 603, 604, 605, 606, 607, 608, 609, 610]);
  });

  it("Should_KeepTickSpacing_When_TheWallClockIsSetBackAnHour_TC-FR8-02", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    vi.setSystemTime(Date.now() - 60 * MINUTE);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [601, 602, 603, 604, 605, 606, 607, 608, 609, 610]);
  });

  it("Should_MarkASlotUpWith4MinutesAndDownWith3_TC-FR9-01_TC-FR9-02", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 4, 5, 6, 7]); // slot 0: 4 minutes, slot 1: 3 minutes

    await uptime.runLoyaltyCheckin();

    const slots = Buffer.from(String(reports[0].slots), "base64");
    assert.equal(slots[0] & 0x80, 0x80);
    assert.equal(slots[0] & 0x40, 0);
    assert.equal(reports[0].up, 1);
  });

  it("Should_KeepRecordedMinutesAcrossARestart_TC-FR14-01", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    uptime.stopLoyaltyUptime();

    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [601, 602, 603, 604, 605, 606, 607, 608]);
  });

  it("Should_RecordTheHostBootId_When_TheKernelProvidesOne", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    const bootIdPath = "/proc/sys/kernel/random/boot_id";
    const expected = fs.existsSync(bootIdPath) ? [fs.readFileSync(bootIdPath, "utf8").trim()] : [];
    assert.deepEqual(repo.listBootIds("2026-12-16"), expected);
  });
});

describe("clock anchoring", () => {
  it("Should_RecordNoSlots_When_TheClockReads1970AndHasNotSynced_TC-FR10-01", async () => {
    startAt("2026-12-16T10:00:00Z", "1970-01-01T00:00:00Z");
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });
    uptime.startLoyaltyUptime();

    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    assert.equal(countMinutes(), 0);
  });

  it("Should_RecordSlotsInTheServersUtcDay_When_TheDeviceSyncs_TC-FR10-02", async () => {
    startAt("2026-12-16T10:00:00Z", "1970-01-01T00:00:00Z");
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    tokens.getValidAccessToken.mockResolvedValue({ ok: true, accessToken: "access-1" });
    await uptime.runLoyaltyCheckin();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [606, 607]);
    assert.deepEqual(repo.listUptimeMinutes("1970-01-01"), []);
  });

  it("Should_ForceASyncBeforeTheNextSlot_When_TheClockJumpsOver120Seconds_TC-FR10-03", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    assert.equal(checkins.length, 1);

    vi.setSystemTime(Date.now() + 121_000);
    await vi.advanceTimersByTimeAsync(MINUTE);

    assert.equal(checkins.length, 2);
    assert.equal(checkins[1].minutesSoFar, 2); // the sync ran before the third minute was recorded
    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [601, 602, 603]);
  });

  it("Should_NotForceASync_When_TheClockMovesUnder120Seconds", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    vi.setSystemTime(Date.now() + 119_000);
    await vi.advanceTimersByTimeAsync(MINUTE);

    assert.equal(checkins.length, 1);
  });

  it("Should_PutTicksAt2358And0002InDifferentUtcDays_TC-FR10-04", async () => {
    startAt("2026-12-16T23:57:30Z");
    uptime.startLoyaltyUptime();

    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [1438, 1439]);
    assert.deepEqual(repo.listUptimeMinutes("2026-12-17"), [0, 1, 2]);
  });
});

describe("check-ins", () => {
  it("Should_CheckIn4TimesAnHour_EachWithinTheJitterWindow_TC-FR11-01", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();

    await vi.advanceTimersByTimeAsync(61 * MINUTE);

    assert.equal(checkins.length, 5); // one at start, then 4 in the hour
    const start = checkins[0].at;
    checkins.slice(1).forEach((checkin, index) => {
      const offset = checkin.at - start - (index + 1) * 15 * MINUTE;
      assert.ok(Math.abs(offset) <= MINUTE, `check-in ${index + 1} is ${offset} ms off its 15-minute mark`);
    });
  });

  it("Should_EchoThePreviousChallengeWithTheDeviceToken_TC-FR11-02", async () => {
    startAt("2026-12-16T10:00:00Z");

    await uptime.runLoyaltyCheckin();
    await uptime.runLoyaltyCheckin();

    assert.deepEqual(checkins[0].body, {});
    assert.deepEqual(checkins[1].body, { challenge: "challenge-1" });
    assert.equal(checkins[1].authorization, "Bearer access-1");
  });

  it("Should_RefreshTheTokenAndRetryOnce_When_TheCheckInGets401_WithoutLosingSlots", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-16", [500, 501]);
    const normal = checkinReply;
    checkinReply = () => {
      checkinReply = normal;
      return [401, { success: false, message: "Invalid or expired device access token" }];
    };
    tokens.getValidAccessToken.mockImplementation(async (options?: { forceRefresh?: boolean }) =>
      options?.forceRefresh ? { ok: true, accessToken: "access-2" } : { ok: true, accessToken: "access-1" },
    );

    await uptime.runLoyaltyCheckin();

    assert.equal(checkins.length, 2);
    assert.equal(checkins[1].authorization, "Bearer access-2");
    assert.deepEqual(tokens.getValidAccessToken.mock.calls[1][0], { forceRefresh: true });
    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [500, 501]);
  });

  it("Should_NotRetry_When_TheRefreshFindsTheDeviceRevoked", async () => {
    startAt("2026-12-16T10:00:00Z");
    checkinReply = () => [401, { success: false, code: "DEVICE_REVOKED", message: "Device revoked" }];
    tokens.getValidAccessToken.mockImplementation(async (options?: { forceRefresh?: boolean }) =>
      options?.forceRefresh ? { ok: false, status: "revoked" } : { ok: true, accessToken: "access-1" },
    );

    await uptime.runLoyaltyCheckin();

    assert.equal(checkins.length, 1);
  });

  it("Should_NotCheckIn_When_TheDeviceIsNotConnected", async () => {
    startAt("2026-12-16T10:00:00Z");
    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });

    await uptime.runLoyaltyCheckin();

    assert.equal(fetchMock.mock.calls.length, 0);
  });

  it("Should_StopRecording_When_TheDeviceIsNoLongerConnected", async () => {
    startAt("2026-12-16T10:00:00Z");
    uptime.startLoyaltyUptime();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    tokens.getValidAccessToken.mockResolvedValue({ ok: false, status: "unauthenticated" });
    await uptime.runLoyaltyCheckin();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);

    assert.deepEqual(repo.listUptimeMinutes("2026-12-16"), [601, 602]);
  });

  it("Should_KeepRunning_When_ACheckInFailsOnTheNetwork", async () => {
    startAt("2026-12-16T10:00:00Z");
    checkinReply = () => [502, { success: false, message: "Bad gateway" }];

    await assert.doesNotReject(uptime.runLoyaltyCheckin());
  });
});

describe("daily reports", () => {
  it("Should_SendAReportWithEveryFieldAtMost1Kb_ForACompletedDay_TC-FR12-01_TC-FR12-02", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    for (let i = 0; i < 20; i++) repo.recordBootId("2026-12-15", crypto.randomUUID());
    repo.saveDayNonce("2026-12-15", "0123456789abcdef0123456789abcdef");

    await uptime.runLoyaltyCheckin();

    assert.equal(reports.length, 1);
    const report = reports[0];
    assert.deepEqual(Object.keys(report), REPORT_FIELDS);
    assert.equal(report.v, 1);
    assert.equal(report.deviceId, deviceId);
    assert.equal(report.day, "2026-12-15");
    assert.equal(Buffer.from(String(report.slots), "base64").length, 36);
    assert.equal(report.up, 1);
    assert.equal((report.bootIds as string[]).length, 16);
    assert.equal(typeof report.appVersion, "string");
    assert.equal(report.configVersion, 3);
    assert.equal(report.nonce, "0123456789abcdef0123456789abcdef");
    assert.equal(report.prev, null);
    assert.ok(rawReportBodies[0].length <= 1024, `report is ${rawReportBodies[0].length} bytes`);
    assert.deepEqual(reportStates(), [{ day: "2026-12-15", state: "sent", lastError: null, attempts: 1 }]);
  });

  it("Should_SendANullNonce_When_TheDeviceNeverCheckedInThatDay", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);

    await uptime.runLoyaltyCheckin();

    assert.equal(reports[0].nonce, null);
  });

  it("Should_ChainEachReportToTheHashOfThePreviousOne_TC-FR12-03", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-14", [0, 1, 2, 3]);
    seedMinutes("2026-12-15", [10, 11, 12, 13]);

    await uptime.runLoyaltyCheckin();

    assert.equal(reports.length, 2);
    assert.equal(reports[1].prev, uptime.reportHash(reports[0] as Parameters<typeof uptime.reportHash>[0]));
  });

  it("Should_ChainPastARefusedReport_ToTheLastReportTheServerCanHold", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-13", [0, 1, 2, 3]);
    seedMinutes("2026-12-14", [0, 1, 2, 3]);
    reportReply = (report) =>
      report.day === "2026-12-14"
        ? [409, { success: false, code: "REPORT_CONFLICT", message: "refused" }]
        : [200, { success: true, data: { day: report.day, witnessedWindows: 0, rewardableSlots: 0, validPingDay: false, scoreable: true } }];
    await uptime.runLoyaltyCheckin();

    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    await uptime.runLoyaltyCheckin();

    assert.equal(reports[2].day, "2026-12-15");
    assert.equal(reports[2].prev, uptime.reportHash(reports[0] as Parameters<typeof uptime.reportHash>[0]));
  });

  it("Should_HashLikeTheIntegritasServer", () => {
    // Computed with the UMS `reportHash` (integritas-website src/lib/loyalty/submitReport.ts) on 16 Dec 2026.
    const report = {
      v: 1 as const,
      deviceId: "pi-test-vector",
      day: "2026-12-15",
      slots: Buffer.alloc(36, 0xf0).toString("base64"),
      up: 144,
      bootIds: ["3f1c2a9e-1b7d-4c55-9a0e-0d6e2b7f4a11"],
      appVersion: "0.46.0",
      configVersion: 1,
      nonce: "0123456789abcdef0123456789abcdef",
      prev: null,
    };

    assert.equal(uptime.reportHash(report), "22af880799c42654cb08f75da419f843873df648dcd36929e732b6eedde48d4d");
  });

  it("Should_NotReportToday_Or_DaysOlderThan7Days", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-16", [0, 1, 2, 3]);
    seedMinutes("2026-12-08", [0, 1, 2, 3]);

    await uptime.runLoyaltyCheckin();

    assert.equal(reports.length, 0);
  });

  it("Should_SendQueuedReportsOldestFirst_When_ConnectivityReturnsAfter3Days_TC-FR13-01", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    seedMinutes("2026-12-13", [0, 1, 2, 3]);
    seedMinutes("2026-12-14", [0, 1, 2, 3]);

    await uptime.runLoyaltyCheckin();

    assert.deepEqual(reports.map((report) => report.day), ["2026-12-13", "2026-12-14", "2026-12-15"]);
  });

  it("Should_DropTheOldest_When_8ReportsAreUnsent_TC-FR13-02", async () => {
    startAt("2026-12-16T10:00:00Z");
    for (let day = 8; day <= 16; day++) seedMinutes(`2026-12-${String(day).padStart(2, "0")}`, [0, 1, 2, 3]);
    reportReply = () => [502, { success: false, message: "Bad gateway" }];
    await uptime.runLoyaltyCheckin(); // builds 12-09 to 12-15; 12-08 is too old and 12-16 is today

    vi.setSystemTime(Date.now() + DAY);
    serverBase += DAY;
    await uptime.runLoyaltyCheckin();

    const states = reportStates() as Array<{ day: string; state: string }>;
    assert.equal(states.find((row) => row.day === "2026-12-09")?.state, "expired");
    assert.equal(states.length, 8); // 8 unsent reports, 12-09 to 12-16
    assert.equal(states.filter((row) => row.state === "queued").length, 7); // 12-10 to 12-16
  });

  it("Should_StopSendingAndKeepTheQueue_When_TheServerIsUnreachable_AndResendTheSameBytesLater", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-14", [0, 1, 2, 3]);
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    reportReply = () => [502, { success: false, message: "Bad gateway" }];

    await uptime.runLoyaltyCheckin();
    assert.equal(reports.length, 1);
    assert.deepEqual(
      (reportStates() as Array<{ state: string; attempts: number }>).map((row) => [row.state, row.attempts]),
      [["queued", 1], ["queued", 0]],
    );

    reportReply = (report) => [200, { success: true, data: { day: report.day, witnessedWindows: 0, rewardableSlots: 0, validPingDay: false, scoreable: true } }];
    uptime.stopLoyaltyUptime(); // a restart between attempts
    await uptime.runLoyaltyCheckin();

    assert.equal(rawReportBodies[1], rawReportBodies[0]);
    assert.deepEqual((reportStates() as Array<{ state: string }>).map((row) => row.state), ["sent", "sent"]);
  });

  it.each([
    [409, "REPORT_CONFLICT"],
    [401, "NONCE_INVALID"],
    [400, "INVALID_REPORT"],
  ])("Should_MarkTheReportRefusedAndNotRetry_When_TheServerAnswers%s_%s", async (status, code) => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    reportReply = () => [status, { success: false, code, message: "refused" }];

    await uptime.runLoyaltyCheckin();
    await uptime.runLoyaltyCheckin();

    assert.equal(reports.length, 1);
    assert.deepEqual(reportStates(), [{ day: "2026-12-15", state: "refused", lastError: code, attempts: 1 }]);
  });

  it("Should_KeepTheReportQueued_When_TheServerRateLimits", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    reportReply = () => [429, { success: false, code: "RATE_LIMITED", message: "Too many reports" }];

    await uptime.runLoyaltyCheckin();

    assert.deepEqual((reportStates() as Array<{ state: string }>).map((row) => row.state), ["queued"]);
  });

  it("Should_KeepTheReportQueued_When_ItGetsATokenError401", async () => {
    startAt("2026-12-16T10:00:00Z");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);
    reportReply = () => [401, { success: false, message: "Invalid or expired device access token" }];

    await uptime.runLoyaltyCheckin();

    assert.deepEqual((reportStates() as Array<{ state: string }>).map((row) => row.state), ["queued"]);
  });
});

describe("hardware identifier (FR-148)", () => {
  it("Should_SendTheHardwareIdWithEachCheckin_When_OneIsAvailable", async () => {
    startAt("2026-12-16T10:00:00Z");
    hardware.readLoyaltyHardwareId.mockResolvedValue("dc:a6:32:01:02:03");

    await uptime.runLoyaltyCheckin();
    await uptime.runLoyaltyCheckin();

    assert.deepEqual(checkins[0].body, { hardwareId: "dc:a6:32:01:02:03" });
    assert.deepEqual(checkins[1].body, { challenge: "challenge-1", hardwareId: "dc:a6:32:01:02:03" });
  });

  it("Should_SendNoHardwareIdField_When_ThereIsNoConsentOrNoHostAgent", async () => {
    startAt("2026-12-16T10:00:00Z");

    await uptime.runLoyaltyCheckin();

    assert.equal(hardware.readLoyaltyHardwareId.mock.calls.length, 1);
    assert.equal("hardwareId" in checkins[0].body, false);
  });

  it("Should_KeepTheHardwareIdOutOfReports", async () => {
    startAt("2026-12-16T10:00:00Z");
    hardware.readLoyaltyHardwareId.mockResolvedValue("dc:a6:32:01:02:03");
    seedMinutes("2026-12-15", [0, 1, 2, 3]);

    await uptime.runLoyaltyCheckin();

    assert.equal(rawReportBodies.length, 1);
    assert.ok(!rawReportBodies[0].includes("dc:a6"));
  });
});

describe("today so far (FR-39)", () => {
  it("Should_BeUnknown_Until_TheClockIsSyncedByACheckin", () => {
    startAt("2026-12-16T10:00:00Z");

    assert.equal(uptime.getLoyaltyToday(), null);
  });

  it("Should_CountUpSlotsOfTheServerTimeDay_And_GiveTheDayEnd", async () => {
    startAt("2026-12-16T10:02:30Z", "2026-12-16T09:00:00Z"); // the wall clock is an hour off; server time counts
    seedMinutes("2026-12-16", [0, 1, 2, 3, 5, 6, 7, 600, 601, 602, 603]); // slots 0 and 120 up; slot 1 has 3 minutes
    seedMinutes("2026-12-15", [100, 101, 102, 103]);
    await uptime.runLoyaltyCheckin();

    assert.deepEqual(uptime.getLoyaltyToday(), {
      day: "2026-12-16",
      upSlots: 2,
      slotsSoFar: 121,
      uptimePct: 0, // 2 of 288 slots is 0.69%: rounded down, so a step is never shown as reached early
      dayEndsAt: "2026-12-17T00:00:00.000Z",
    });
  });
});
