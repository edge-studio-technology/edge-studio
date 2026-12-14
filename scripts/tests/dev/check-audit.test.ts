import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAuditReport } from "../../dev/check-audit.mjs";

const advisory = {
  name: "picomatch", dependency: "picomatch", url: "https://github.com/advisories/GHSA-fc5q-39xc-vjpf", severity: "high"
};

type Finding = { name: string; severity: string; nodes: string[]; via: Array<string | typeof advisory> };

function fixture() {
  const lock: { lockfileVersion: number; packages: Record<string, { name?: string; version?: string; dev?: boolean }> } = { lockfileVersion: 3, packages: {
    "": { name: "example" },
    "node_modules/picomatch": { version: "4.0.7", dev: true },
    "node_modules/vitest": { version: "4.1.12", dev: true },
    "node_modules/@vitest/coverage-v8": { version: "4.1.12", dev: true }
  } };
  const report: { auditReportVersion: number; vulnerabilities: Record<string, Finding> } = { auditReportVersion: 2, vulnerabilities: {
    picomatch: { name: "picomatch", severity: "high", nodes: ["node_modules/picomatch"], via: [advisory] },
    vitest: { name: "vitest", severity: "high", nodes: ["node_modules/vitest"], via: ["picomatch", "@vitest/coverage-v8"] },
    "@vitest/coverage-v8": { name: "@vitest/coverage-v8", severity: "high", nodes: ["node_modules/@vitest/coverage-v8"], via: ["vitest"] }
  } };
  return { lock, report };
}

describe("npm audit gate", () => {
  it("passes a clean report", () => {
    expect(() => checkAuditReport({ auditReportVersion: 2, vulnerabilities: {} }, fixture().lock)).not.toThrow();
  });

  it("blocks development-only findings, including derived findings in cycles", () => {
    const { report, lock } = fixture();
    expect(() => checkAuditReport(report, lock))
      .toThrow("Blocking npm audit findings: picomatch, vitest, @vitest/coverage-v8");
  });

  it.each(["moderate", "high", "critical"])("blocks a %s finding", (severity) => {
    const { lock } = fixture();
    const report = { auditReportVersion: 2, vulnerabilities: {
      picomatch: { name: "picomatch", severity, nodes: ["node_modules/picomatch"], via: [{ ...advisory, severity }] }
    } };
    expect(() => checkAuditReport(report, lock)).toThrow("Blocking npm audit findings: picomatch");
  });

  it.each(["info", "low"])("allows a %s finding", (severity) => {
    const { lock } = fixture();
    const report = { auditReportVersion: 2, vulnerabilities: {
      picomatch: { name: "picomatch", severity, nodes: ["node_modules/picomatch"], via: [{ ...advisory, severity }] }
    } };
    expect(() => checkAuditReport(report, lock)).not.toThrow();
  });

  it.each([{}, { error: { code: "ENOAUDIT" } }, { auditReportVersion: 3, vulnerabilities: {} }])("fails closed on invalid audit responses", (report) => {
    expect(() => checkAuditReport(report, fixture().lock)).toThrow("Invalid npm audit response");
  });

  it("rejects a lock file without v3 dependency metadata", () => {
    expect(() => checkAuditReport({ auditReportVersion: 2, vulnerabilities: {} }, { lockfileVersion: 2, packages: {} }))
      .toThrow("Expected a v3 package lock");
  });

  it("rejects missing lock nodes, unresolved dependencies, invalid advisories and advisory-free cycles", () => {
    for (const failure of ["node", "dependency", "advisory", "cycle"]) {
      const { report, lock } = fixture();
      if (failure === "node") report.vulnerabilities.picomatch.nodes = ["node_modules/missing"];
      if (failure === "dependency") report.vulnerabilities.vitest.via = ["missing"];
      if (failure === "advisory") (report.vulnerabilities.picomatch.via as unknown[]) = [{ name: "picomatch" }];
      if (failure === "cycle") report.vulnerabilities.picomatch.via = ["vitest"];
      expect(() => checkAuditReport(report, lock)).toThrow(failure === "node" || failure === "advisory" ? "Invalid npm audit" : undefined);
    }
  });

  it.each([
    'process.exit(2);',
    'console.log("not JSON");',
    'console.log(JSON.stringify({ error: { code: "ENOAUDIT" } })); process.exit(1);'
  ])("fails the CLI when the audit command errors or returns invalid data", (source) => {
    const folder = mkdtempSync(join(tmpdir(), "edge-audit-test-"));
    try {
      const npm = join(folder, "npm-fixture.cjs");
      writeFileSync(npm, source);
      const result = spawnSync(process.execPath, [fileURLToPath(new URL("../../dev/check-audit.mjs", import.meta.url))], {
        encoding: "utf8", env: { ...process.env, npm_execpath: npm }
      });
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("audit: passed");
      expect(result.stderr).not.toBe("");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
