// Packages the desktop app. Run `npm run fetch-runtime` and `npm run stage` first: the installer carries their output.
import fs from "node:fs";

const rootPackage = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export default {
  appId: "technology.edge-studio.desktop",
  productName: "Edge Studio",
  copyright: "Edge Studio contributors",
  // The Pi and desktop share one release version (ADR 0050).
  extraMetadata: { version: rootPackage.version },
  directories: { output: "release", buildResources: "build" },
  files: ["dist/**/*", "package.json"],
  // Writes latest.yml beside the installer and tells electron-updater to look for updates in this repository's
  // releases; the release workflow uploads both (ADR 0050).
  publish: { provider: "github", owner: "edge-studio-technology", repo: "edge-studio" },
  // main.ts looks for these under process.resourcesPath when packaged.
  extraResources: [
    { from: "staged", to: "staged" },
    { from: "runtime/minima", to: "runtime/minima" },
    { from: "runtime/publisher", to: "runtime/publisher" },
  ],
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "build/icon.png",
    extraResources: [{ from: "runtime/win32-x64", to: "runtime/win32-x64" }],
  },
  mac: {
    // One build machine makes both: Intel and Apple Silicon each get their own disk image and Java runtime.
    target: [{ target: "dmg", arch: ["x64", "arm64"] }],
    icon: "build/icon.png",
    category: "public.app-category.utilities",
    extraResources: [{ from: "runtime/darwin-${arch}", to: "runtime/darwin-${arch}" }],
    // Ad-hoc signed until there is an Apple Developer ID: Apple Silicon runs no unsigned code. The hardened runtime
    // comes with notarization; it needs entitlements for the bundled Java runtime first (ADR 0050).
    identity: "-",
    hardenedRuntime: false,
  },
  dmg: {
    artifactName: "Edge-Studio-${version}-${arch}.${ext}",
  },
  nsis: {
    // GitHub Releases replaces spaces in asset names, so the file name has none.
    artifactName: "Edge-Studio-Setup-${version}.${ext}",
    oneClick: true,
    perMachine: false,
    // The wallet and all app data live in %APPDATA%\Edge Studio; uninstalling must never remove them.
    deleteAppDataOnUninstall: false,
    include: "build/installer.nsh",
  },
};
