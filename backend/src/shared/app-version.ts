import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { getBuildIdentity } from "./build-identity.js";

// update-agent is the single source of truth for the installed app version:
// install.sh writes this file at install time from the signed manifest, and
// update-agent keeps it current after every applied update. Read-only mount,
// see docker-compose.yml (`UPDATE_AGENT_STATE_DIR` -> `/update-agent-state`).
const UPDATE_AGENT_STATE_DIR = "/update-agent-state";

export function getAppVersion() {
  // The desktop app has no update agent; its installer sets the build version (ADR 0050).
  if (env.platform === "desktop") return getBuildIdentity()?.version ?? "Unknown version";
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(UPDATE_AGENT_STATE_DIR, "last-applied-manifest.json"), "utf8")) as { version?: string };
    if (parsed.version) return parsed.version;
  } catch {
    // Not recorded yet — native dev, a from-source build, or update-agent has never
    // applied/recorded a manifest. Report this plainly rather than falling back to a
    // package.json version, which would misrepresent an unverified build as a real release
    // version (backend/package.json's own version, unrelated to the app release version).
  }

  return "Unknown version";
}
