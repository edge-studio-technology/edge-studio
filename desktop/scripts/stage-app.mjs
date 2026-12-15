// Copies the built backend and frontend into desktop/staged/ and installs the backend's production dependencies
// there. Build them first: `npm --prefix backend run build` and `npm --prefix frontend run build`.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopDir, "..");
const stagedDir = path.join(desktopDir, "staged");

function requireBuilt(folder, buildCommand) {
  if (!fs.existsSync(folder)) throw new Error(`${folder} is missing. Run \`${buildCommand}\` first.`);
}

const backendDist = path.join(repoRoot, "backend", "dist");
const frontendDist = path.join(repoRoot, "frontend", "dist");
requireBuilt(backendDist, "npm --prefix backend run build");
requireBuilt(frontendDist, "npm --prefix frontend run build");

fs.rmSync(stagedDir, { recursive: true, force: true });
const stagedBackend = path.join(stagedDir, "backend");
fs.mkdirSync(stagedBackend, { recursive: true });
fs.cpSync(backendDist, path.join(stagedBackend, "dist"), { recursive: true });
for (const file of ["package.json", "package-lock.json"]) {
  fs.copyFileSync(path.join(repoRoot, "backend", file), path.join(stagedBackend, file));
}
fs.cpSync(frontendDist, path.join(stagedDir, "frontend"), { recursive: true });

console.log("Installing backend production dependencies...");
// No install scripts: better-sqlite3 then loads its bundled prebuilt binary, so staging needs no C++ build tools.
execSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", { cwd: stagedBackend, stdio: "inherit" });
console.log(`Staged backend and frontend in ${stagedDir}`);
