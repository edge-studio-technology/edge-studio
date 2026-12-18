import crypto from "node:crypto";
import fs from "node:fs";
import { getAppVersion } from "../../shared/app-version.js";
import {
  IntegritasConnectError,
  getLoyaltyConfigVersion,
  loyaltyCheckin,
  submitLoyaltyReport,
} from "../integritas-auth/integritas-auth-client.service.js";
import { getOrCreateDevice } from "../integritas-auth/integritas-auth-device-identity.service.js";
import { getValidAccessToken } from "../integritas-auth/integritas-auth-token-manager.service.js";
import { readLoyaltyHardwareId } from "./loyaltyHardwareId.service.js";
import * as repo from "./loyaltyUptime.repository.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const CHECKIN_INTERVAL_MS = 15 * MINUTE_MS;
const CHECKIN_JITTER_MS = MINUTE_MS;
const CLOCK_JUMP_MS = 120_000;
const REPORT_DAYS = 7;
const KEEP_DAYS = 8;
const SLOTS_PER_DAY = 288;
const MINUTES_PER_SLOT = 5;
const UP_MINUTES_PER_SLOT = 4;
const MAX_BOOT_IDS = 16;
const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";

/** The daily report the Integritas server accepts (LP-04). Field order is part of the hash and must not change. */
export type DailyReport = {
  v: 1;
  deviceId: string;
  day: string;
  slots: string;
  up: number;
  bootIds: string[];
  appVersion: string;
  configVersion: number;
  nonce: string | null;
  prev: string | null;
};

const REPORT_FIELDS = ["v", "deviceId", "day", "slots", "up", "bootIds", "appVersion", "configVersion", "nonce", "prev"] as const;

/** Server time = the last check-in's server time plus monotonic time since; the wall clock is never used for slots. */
let anchor: { serverMs: number; mono: number } | null = null;
let lastChallenge: string | undefined;
let tickTimer: NodeJS.Timeout | null = null;
let checkinTimer: NodeJS.Timeout | null = null;
let lastWall = 0;
let lastMono = 0;
let loopStartMono = 0;
let checkinIndex = 0;
let checkinInFlight: Promise<void> | null = null;

const monotonicNow = () => performance.now();
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const serverNow = () => (anchor ? anchor.serverMs + (monotonicNow() - anchor.mono) : null);

/** SHA-256 hex of the report's fields in their fixed order, the same as the Integritas server computes. */
export function reportHash(report: DailyReport): string {
  const ordered = Object.fromEntries(REPORT_FIELDS.map((field) => [field, report[field]]));
  return crypto.createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

function readBootId(): string | null {
  try {
    const bootId = fs.readFileSync(BOOT_ID_PATH, "utf8").trim();
    return bootId && bootId.length <= 64 ? bootId : null;
  } catch {
    return null; // not Linux (desktop edition)
  }
}

/** FR-8 to FR-10: records the current minute of the server-time day, once synced. */
async function recordTick() {
  const wall = Date.now();
  const mono = monotonicNow();
  const jumped = Math.abs(wall - lastWall - (mono - lastMono)) > CLOCK_JUMP_MS;
  lastWall = wall;
  lastMono = mono;
  if (jumped && anchor) {
    anchor = null;
    await runLoyaltyCheckin(); // a new sync before any further slot is assigned
  }

  const now = serverNow();
  if (now === null) return;
  const day = isoDay(now);
  repo.recordUptimeMinute(day, Math.floor((now % DAY_MS) / MINUTE_MS));
  const bootId = readBootId();
  if (bootId) repo.recordBootId(day, bootId);
}

/** FR-9: a 5-minute slot is up when at least 4 of its minutes were recorded. */
function upSlotsOf(day: string): boolean[] {
  const minutesPerSlot = new Array<number>(SLOTS_PER_DAY).fill(0);
  for (const minute of repo.listUptimeMinutes(day)) minutesPerSlot[Math.floor(minute / MINUTES_PER_SLOT)] += 1;
  return minutesPerSlot.map((minutes) => minutes >= UP_MINUTES_PER_SLOT);
}

function buildReport(day: string, configVersion: number): DailyReport {
  const slots = Buffer.alloc(SLOTS_PER_DAY / 8);
  let up = 0;
  upSlotsOf(day).forEach((isUp, slot) => {
    if (!isUp) return;
    slots[slot >> 3] |= 0x80 >> (slot & 7);
    up += 1;
  });
  return {
    v: 1,
    deviceId: getOrCreateDevice().deviceId,
    day,
    slots: slots.toString("base64"),
    up,
    bootIds: repo.listBootIds(day).slice(0, MAX_BOOT_IDS),
    appVersion: getAppVersion().slice(0, 64) || "Unknown version",
    configVersion,
    nonce: repo.getDayNonce(day),
    prev: repo.latestReportHashBefore(day),
  };
}

/** FR-12: freezes a report for every finished day of the last 7 that has data, so resends are byte-identical. */
async function buildDueReports(accessToken: string, now: number) {
  const days = repo.listUnreportedDays(isoDay(now - REPORT_DAYS * DAY_MS), isoDay(now));
  if (days.length === 0) return;
  const configVersion = await getLoyaltyConfigVersion(accessToken);
  for (const day of days) {
    const report = buildReport(day, configVersion);
    repo.insertQueuedReport(day, JSON.stringify(report), reportHash(report));
  }
}

const isFinalRefusal = (error: IntegritasConnectError) =>
  error.status === 400 || error.status === 409 || (error.status === 401 && error.code === "NONCE_INVALID");

/** FR-13: sends queued reports oldest first; drops those more than 7 days old; stops at the first transient failure. */
async function sendQueuedReports(accessToken: string, now: number) {
  const oldestKept = isoDay(now - REPORT_DAYS * DAY_MS);
  for (const row of repo.listQueuedReports()) {
    if (row.day < oldestKept) {
      repo.markReport(row.day, "expired", null, false);
      continue;
    }
    try {
      await submitLoyaltyReport(accessToken, JSON.parse(row.body));
      repo.markReport(row.day, "sent", null, true);
    } catch (error) {
      if (error instanceof IntegritasConnectError && isFinalRefusal(error)) {
        repo.markReport(row.day, "refused", error.code ?? `HTTP_${error.status}`, true);
        continue;
      }
      repo.markReport(row.day, "queued", error instanceof Error ? error.message.slice(0, 200) : "send failed", true);
      return;
    }
  }
}

async function checkInAndReport() {
  let access = await getValidAccessToken();
  if (!access.ok) {
    anchor = null; // disconnected or revoked: stop recording until a check-in succeeds again
    return;
  }
  const hardwareId = await readLoyaltyHardwareId(); // FR-148, opt-in
  let result;
  try {
    result = await loyaltyCheckin(access.accessToken, lastChallenge, hardwareId);
  } catch (error) {
    if (!(error instanceof IntegritasConnectError && error.status === 401)) throw error;
    // FR-11: a rejected token gets one refresh and one retry; a revoked device ends here (the refresh marks it).
    access = await getValidAccessToken({ forceRefresh: true });
    if (!access.ok) {
      anchor = null;
      return;
    }
    result = await loyaltyCheckin(access.accessToken, lastChallenge, hardwareId);
  }

  const serverMs = Date.parse(result.serverTime);
  if (!Number.isFinite(serverMs)) throw new Error("Integritas check-in returned no server time");
  anchor = { serverMs, mono: monotonicNow() };
  lastChallenge = result.challenge;
  repo.saveDayNonce(result.day, result.nonce);

  try {
    await buildDueReports(access.accessToken, serverMs);
  } catch (error) {
    console.warn("Loyalty: building daily uptime reports failed", error instanceof Error ? error.message : error);
  }
  await sendQueuedReports(access.accessToken, serverMs);
  repo.trimUptimeRows(isoDay(serverMs - KEEP_DAYS * DAY_MS));
}

/** FR-39: today's up slots so far on the server-time day; null until a check-in has synced the clock. */
export function getLoyaltyToday(): { day: string; upSlots: number; slotsSoFar: number; uptimePct: number; dayEndsAt: string } | null {
  const now = serverNow();
  if (now === null) return null;
  const day = isoDay(now);
  const upSlots = upSlotsOf(day).filter(Boolean).length;
  return {
    day,
    upSlots,
    slotsSoFar: Math.floor((now % DAY_MS) / (MINUTES_PER_SLOT * MINUTE_MS)) + 1,
    uptimePct: Math.floor((upSlots / SLOTS_PER_DAY) * 100),
    dayEndsAt: new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString(),
  };
}

/** One authenticated check-in, then report building and sending. Never rejects; concurrent callers share one run. */
export function runLoyaltyCheckin(): Promise<void> {
  checkinInFlight ??= checkInAndReport()
    .catch((error) => console.warn("Loyalty: uptime check-in failed", error instanceof Error ? error.message : error))
    .finally(() => {
      checkinInFlight = null;
    });
  return checkinInFlight;
}

/** FR-11: check-ins on a fixed 15-minute grid from start, each moved by up to ±60 s of random jitter. */
function scheduleNextCheckin() {
  checkinIndex += 1;
  const jitter = (Math.random() * 2 - 1) * CHECKIN_JITTER_MS;
  const due = loopStartMono + checkinIndex * CHECKIN_INTERVAL_MS + jitter;
  checkinTimer = setTimeout(() => {
    scheduleNextCheckin();
    void runLoyaltyCheckin();
  }, Math.max(0, due - monotonicNow()));
}

export function startLoyaltyUptime() {
  if (tickTimer) return;
  lastWall = Date.now();
  lastMono = monotonicNow();
  loopStartMono = lastMono;
  checkinIndex = 0;
  tickTimer = setInterval(() => {
    recordTick().catch((error) => console.warn("Loyalty: uptime tick failed", error instanceof Error ? error.message : error));
  }, MINUTE_MS);
  scheduleNextCheckin();
  void runLoyaltyCheckin();
}

export function stopLoyaltyUptime() {
  if (tickTimer) clearInterval(tickTimer);
  if (checkinTimer) clearTimeout(checkinTimer);
  tickTimer = null;
  checkinTimer = null;
  anchor = null;
  lastChallenge = undefined;
}
