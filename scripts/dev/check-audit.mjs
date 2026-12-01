import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const severities = ["info", "low", "moderate", "high", "critical"];

export function checkAuditReport(report, lock) {
  if (report?.error || report?.auditReportVersion !== 2 || !report.vulnerabilities ||
      typeof report.vulnerabilities !== "object" || Array.isArray(report.vulnerabilities)) {
    throw new Error("Invalid npm audit response");
  }
  if (lock?.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== "object") {
    throw new Error("Expected a v3 package lock with dependency metadata");
  }

  const findings = report.vulnerabilities;
  for (const [name, finding] of Object.entries(findings)) {
    if (finding?.name !== name || !severities.includes(finding.severity) ||
        !Array.isArray(finding.via) || !finding.via.length ||
        !Array.isArray(finding.nodes) || !finding.nodes.length ||
        finding.nodes.some((node) => typeof node !== "string" || !lock.packages[node])) {
      throw new Error(`Invalid npm audit finding: ${name}`);
    }
  }

  function trace(name, seen = new Set()) {
    if (seen.has(name)) return [];
    const finding = findings[name];
    if (!finding) throw new Error(`Unresolved npm audit dependency: ${name}`);
    const nextSeen = new Set([...seen, name]);
    const advisories = [];
    for (const via of finding.via) {
      if (typeof via === "string") {
        advisories.push(...trace(via, nextSeen));
      } else if (via && typeof via === "object" && typeof via.url === "string") {
        advisories.push(via);
      } else {
        throw new Error(`Invalid npm audit advisory: ${name}`);
      }
    }
    return advisories;
  }

  const blocked = [];
  for (const [name, finding] of Object.entries(findings)) {
    if (!trace(name).length) throw new Error(`No advisory evidence for ${name}`);
    if (severities.indexOf(finding.severity) >= severities.indexOf("moderate")) blocked.push(name);
  }
  if (blocked.length) throw new Error(`Blocking npm audit findings: ${blocked.join(", ")}`);
}

function run() {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  if (!process.env.npm_execpath) throw new Error("Run this check with npm run audit:moderate");
  for (const folder of ["backend", "frontend", "update-agent"]) {
    const lock = JSON.parse(readFileSync(new URL(`../../${folder}/package-lock.json`, import.meta.url), "utf8"));
    for (const production of [false, true]) {
      const args = [process.env.npm_execpath, "--prefix", folder, "audit", "--json", "--audit-level=moderate"];
      args.push(production ? "--omit=dev" : "--include=dev");
      const result = spawnSync(process.execPath, args, {
        cwd: root, encoding: "utf8", timeout: 90_000, maxBuffer: 10 * 1024 * 1024
      });
      if (result.error || result.signal || ![0, 1].includes(result.status)) {
        throw new Error(`${folder}: npm audit failed to complete`);
      }
      checkAuditReport(JSON.parse(result.stdout), lock);
      console.log(`${folder} ${production ? "production" : "full"} audit: passed`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
