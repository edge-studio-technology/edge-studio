// Downloads what the desktop app bundles: the Java runtime and the Minima Core jar, verified against runtime.lock.json,
// and the marketplace publisher, taken from the image docker-compose.yml pins. Output: desktop/runtime/<platform>-<arch>/java,
// desktop/runtime/minima (jar and licence) and desktop/runtime/publisher.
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
  // Temurin archives hold one top-level folder (for example jdk-11.0.32.1+1-jre); on macOS the runtime itself is in
  // its Contents/Home.
  const [topLevel] = fs.readdirSync(extracted);
  const macHome = path.join(extracted, topLevel, "Contents", "Home");
  fs.rmSync(javaDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(javaDir), { recursive: true });
  fs.renameSync(fs.existsSync(macHome) ? macHome : path.join(extracted, topLevel), javaDir);
  fs.writeFileSync(marker, entry.sha256);
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`Java ready in ${javaDir}`);
}

async function fetchVerifiedFile(label, { url, sha256 }, destination) {
  if (fs.existsSync(destination) && sha256File(destination) === sha256) {
    console.log(`${label}: already present`);
    return;
  }

  console.log(`Downloading ${label}...`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const partialFile = `${destination}.download`;
  await download(url, partialFile);
  assertChecksum(partialFile, sha256);
  fs.renameSync(partialFile, destination);
  console.log(`${label} ready in ${destination}`);
}

// The installer ships Minima Core's Apache-2.0 licence next to the jar it covers.
async function fetchMinima() {
  const minima = lock.minima;
  await fetchVerifiedFile(`Minima Core ${minima.version}`, minima, path.join(runtimeDir, "minima", "minima.jar"));
  await fetchVerifiedFile("Minima Core licence", minima.license, path.join(runtimeDir, "minima", "LICENSE"));
}

const PUBLISHER_IMAGE = "edge-studio-technology/edge-marketplace-publisher";
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(",");

/** Fetches a registry object by digest and refuses it unless its bytes hash to that digest. */
async function fetchVerified(url, digest, headers) {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (actual !== digest) throw new Error(`Digest mismatch for ${url}: expected ${digest}, got ${actual}`);
  return bytes;
}

// The publisher is pure JavaScript, so the image's /app (built code and production dependencies) runs on any OS. Using
// the image the Pi pins keeps one pin for both (ADR 0050). Its layers are the Dockerfile's `COPY ... /app/...` steps.
async function fetchPublisher() {
  const compose = fs.readFileSync(path.join(desktopDir, "..", "docker-compose.yml"), "utf8");
  const indexDigest = compose.match(new RegExp(`${PUBLISHER_IMAGE}@(sha256:[0-9a-f]{64})`))?.[1];
  if (!indexDigest) throw new Error(`docker-compose.yml does not pin ${PUBLISHER_IMAGE} by digest`);

  const publisherDir = path.join(runtimeDir, "publisher");
  const marker = path.join(publisherDir, ".image-digest");
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === indexDigest) {
    console.log("Marketplace publisher: already present");
    return;
  }

  console.log(`Downloading the marketplace publisher (${indexDigest.slice(0, 19)})...`);
  const tokenResponse = await fetch(`https://ghcr.io/token?scope=repository:${PUBLISHER_IMAGE}:pull`);
  if (!tokenResponse.ok) throw new Error(`Registry token request failed (${tokenResponse.status})`);
  const headers = { Authorization: `Bearer ${(await tokenResponse.json()).token}`, Accept: MANIFEST_TYPES };
  const registry = `https://ghcr.io/v2/${PUBLISHER_IMAGE}`;

  const index = JSON.parse(await fetchVerified(`${registry}/manifests/${indexDigest}`, indexDigest, headers));
  const amd64 = index.manifests.find((m) => m.platform?.os === "linux" && m.platform?.architecture === "amd64");
  if (!amd64) throw new Error("The publisher image has no linux/amd64 manifest");
  const manifest = JSON.parse(await fetchVerified(`${registry}/manifests/${amd64.digest}`, amd64.digest, headers));
  const imageConfig = JSON.parse(
    await fetchVerified(`${registry}/blobs/${manifest.config.digest}`, manifest.config.digest, headers),
  );

  // History steps that created a layer line up, in order, with the manifest's layers.
  const layers = [...manifest.layers];
  const appLayers = imageConfig.history
    .filter((step) => !step.empty_layer)
    .map((step) => ({ step, layer: layers.shift() }))
    .filter(({ step }) => /^COPY .*\/app\//.test(step.created_by ?? ""))
    .map(({ layer }) => layer);
  if (appLayers.length === 0) throw new Error("No /app layers found in the publisher image");

  const workDir = fs.mkdtempSync(path.join(runtimeDir, ".publisher-"));
  const extracted = path.join(workDir, "extracted");
  fs.mkdirSync(extracted);
  for (const layer of appLayers) {
    const archive = path.join(workDir, `${layer.digest.slice(7)}.tar.gz`);
    fs.writeFileSync(archive, await fetchVerified(`${registry}/blobs/${layer.digest}`, layer.digest, headers));
    // node_modules/.bin holds symlinks, which Windows cannot create without extra rights; nothing here runs them.
    execFileSync("tar", ["-xzf", archive, "-C", extracted, "--exclude", "app/node_modules/.bin"]);
  }

  fs.rmSync(publisherDir, { recursive: true, force: true });
  fs.renameSync(path.join(extracted, "app"), publisherDir);
  fs.writeFileSync(marker, indexDigest);
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`Marketplace publisher ready in ${publisherDir}`);
}

fs.mkdirSync(runtimeDir, { recursive: true });
await fetchJava();
await fetchMinima();
await fetchPublisher();
