// Downloads the Java runtime and the Minima Core jar that the desktop app bundles, verifying each against
// runtime.lock.json. Output: desktop/runtime/<platform>-<arch>/java and desktop/runtime/minima/minima.jar.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(fs.readFileSync(path.join(desktopDir, "runtime.lock.json"), "utf8"));
const runtimeDir = path.join(desktopDir, "runtime");
const target = process.argv[2] ?? `${process.platform}-${process.arch}`;

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

async function download(url, destination, headers = {}) {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
}

function assertChecksum(filePath, expected) {
  const actual = sha256File(filePath);
  if (actual !== expected) {
    fs.rmSync(filePath, { force: true });
    throw new Error(`Checksum mismatch for ${path.basename(filePath)}: expected ${expected}, got ${actual}`);
  }
}

// bsdtar (Windows 10+, macOS) reads zip archives; GNU tar on Linux does not.
function extractArchive(archive, destination) {
  fs.mkdirSync(destination, { recursive: true });
  if (archive.endsWith(".zip") && process.platform === "linux") {
    execFileSync("unzip", ["-q", "-o", archive, "-d", destination]);
  } else {
    execFileSync("tar", ["-xf", archive, "-C", destination]);
  }
}

async function fetchJava() {
  const entry = lock.java.platforms[target];
  if (!entry) throw new Error(`No Java runtime pinned for ${target} in runtime.lock.json`);

  const javaDir = path.join(runtimeDir, target, "java");
  const marker = path.join(javaDir, ".sha256");
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === entry.sha256) {
    console.log(`Java ${lock.java.release} for ${target}: already present`);
    return;
  }

  const workDir = fs.mkdtempSync(path.join(runtimeDir, ".java-"));
  const archive = path.join(workDir, path.basename(new URL(entry.url).pathname));
  console.log(`Downloading Java ${lock.java.release} for ${target}...`);
  await download(entry.url, archive);
  assertChecksum(archive, entry.sha256);

  const extracted = path.join(workDir, "extracted");
  extractArchive(archive, extracted);
  // Temurin archives hold one top-level folder (for example jdk-11.0.32.1+1-jre).
  const [topLevel] = fs.readdirSync(extracted);
  fs.rmSync(javaDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(javaDir), { recursive: true });
  fs.renameSync(path.join(extracted, topLevel), javaDir);
  fs.writeFileSync(marker, entry.sha256);
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`Java ready in ${javaDir}`);
}

// The Minima Core jar is taken from the same pinned image layer the Pi runs; registry blobs are content-addressed.
async function fetchMinimaJar() {
  const minima = lock.minima;
  const jarFile = path.join(runtimeDir, "minima", "minima.jar");
  if (fs.existsSync(jarFile) && sha256File(jarFile) === minima.jarSha256) {
    console.log(`Minima Core ${minima.version}: already present`);
    return;
  }

  console.log(`Downloading Minima Core ${minima.version} from ${minima.image}...`);
  const tokenResponse = await fetch(
    `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${minima.image}:pull`,
  );
  if (!tokenResponse.ok) throw new Error(`Registry token request failed (${tokenResponse.status})`);
  const { token } = await tokenResponse.json();

  const workDir = fs.mkdtempSync(path.join(runtimeDir, ".minima-"));
  const layer = path.join(workDir, "layer.tar.gz");
  await download(`https://registry-1.docker.io/v2/${minima.image}/blobs/${minima.jarLayerDigest}`, layer, {
    Authorization: `Bearer ${token}`,
  });
  assertChecksum(layer, minima.jarLayerDigest.replace(/^sha256:/, ""));

  execFileSync("tar", ["-xzf", layer, "-C", workDir, minima.jarPathInLayer]);
  const extractedJar = path.join(workDir, ...minima.jarPathInLayer.split("/"));
  assertChecksum(extractedJar, minima.jarSha256);
  fs.mkdirSync(path.dirname(jarFile), { recursive: true });
  fs.copyFileSync(extractedJar, jarFile);
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`Minima Core ready in ${jarFile}`);
}

fs.mkdirSync(runtimeDir, { recursive: true });
await fetchJava();
await fetchMinimaJar();
