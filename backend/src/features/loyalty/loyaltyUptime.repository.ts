import { db } from "../../db/database.js";

export type UptimeReportRow = { day: string; body: string; hash: string; state: "queued" | "sent" | "refused" | "expired"; attempts: number };

export function recordUptimeMinute(day: string, minute: number) {
  db.prepare("INSERT OR IGNORE INTO loyalty_uptime_minutes (day, minute) VALUES (?, ?)").run(day, minute);
}

export function listUptimeMinutes(day: string): number[] {
  return (db.prepare("SELECT minute FROM loyalty_uptime_minutes WHERE day = ? ORDER BY minute").all(day) as Array<{ minute: number }>).map(
    (row) => row.minute,
  );
}

export function recordBootId(day: string, bootId: string) {
  db.prepare("INSERT OR IGNORE INTO loyalty_uptime_boots (day, boot_id, recorded_at) VALUES (?, ?, ?)").run(day, bootId, new Date().toISOString());
}

export function listBootIds(day: string): string[] {
  return (db.prepare("SELECT boot_id FROM loyalty_uptime_boots WHERE day = ? ORDER BY recorded_at, rowid").all(day) as Array<{ boot_id: string }>).map(
    (row) => row.boot_id,
  );
}

export function saveDayNonce(day: string, nonce: string) {
  db.prepare("INSERT INTO loyalty_uptime_days (day, nonce) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET nonce = excluded.nonce").run(day, nonce);
}

export function getDayNonce(day: string): string | null {
  return (db.prepare("SELECT nonce FROM loyalty_uptime_days WHERE day = ?").get(day) as { nonce: string } | undefined)?.nonce ?? null;
}

/** Days from `fromDay` up to (not including) `beforeDay` that have minutes or a nonce and no report yet, oldest first. */
export function listUnreportedDays(fromDay: string, beforeDay: string): string[] {
  return (
    db
      .prepare(
        `SELECT day FROM (SELECT day FROM loyalty_uptime_minutes UNION SELECT day FROM loyalty_uptime_days)
         WHERE day >= ? AND day < ? AND day NOT IN (SELECT day FROM loyalty_uptime_reports) ORDER BY day`,
      )
      .all(fromDay, beforeDay) as Array<{ day: string }>
  ).map((row) => row.day);
}

/** The report the server will hold as the previous one: refused and expired reports never reach it. */
export function latestReportHashBefore(day: string): string | null {
  return (db.prepare("SELECT hash FROM loyalty_uptime_reports WHERE day < ? AND state IN ('queued', 'sent') ORDER BY day DESC LIMIT 1").get(day) as { hash: string } | undefined)?.hash ?? null;
}

export function insertQueuedReport(day: string, body: string, hash: string) {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO loyalty_uptime_reports (day, body, hash, state, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)").run(day, body, hash, now, now);
}

export function listQueuedReports(): UptimeReportRow[] {
  return db.prepare("SELECT day, body, hash, state, attempts FROM loyalty_uptime_reports WHERE state = 'queued' ORDER BY day").all() as UptimeReportRow[];
}

export function markReport(day: string, state: UptimeReportRow["state"], lastError: string | null, countAttempt: boolean) {
  db.prepare("UPDATE loyalty_uptime_reports SET state = ?, last_error = ?, attempts = attempts + ?, updated_at = ? WHERE day = ?").run(
    state,
    lastError,
    countAttempt ? 1 : 0,
    new Date().toISOString(),
    day,
  );
}

/** Removes minutes, boot ids and nonces of days before `beforeDay`; reports are kept for the `prev` chain. */
export function trimUptimeRows(beforeDay: string) {
  for (const table of ["loyalty_uptime_minutes", "loyalty_uptime_boots", "loyalty_uptime_days"]) {
    db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(beforeDay);
  }
}
