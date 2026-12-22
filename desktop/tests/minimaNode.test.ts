import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { startMinimaNode } from "../src/minimaNode.ts";

// The stub Java binary is a shell script, which Windows cannot run.
it("starts Minima in daemon mode", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minima-node-"));
  try {
    const javaHome = path.join(dir, "java");
    fs.mkdirSync(path.join(javaHome, "bin"), { recursive: true });
    fs.writeFileSync(path.join(javaHome, "bin", "java"), '#!/bin/sh\necho "daemon=$minima_daemon"\n', { mode: 0o755 });

    const node = startMinimaNode({
      javaHome,
      jarFile: "minima.jar",
      dataDir: path.join(dir, "data"),
      logFile: path.join(dir, "minima.log"),
      rpcPassword: "test",
    });
    let output = "";
    node.stdout?.on("data", (chunk) => (output += chunk));
    await once(node, "close");

    assert.equal(output, "daemon=true\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
