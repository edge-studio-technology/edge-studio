// Checks GitHub Releases for a newer installer, downloads it in the background and installs it when the user agrees
// (ADR 0050). Kept free of Electron imports so it can be tested; main.ts passes in electron-updater's autoUpdater.

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

type AutoUpdateOptions = {
  updater: Updater;
  /** Resolves true when the user wants to restart and install now. */
  askToRestart: (version: string) => Promise<boolean>;
  log: (message: string) => void;
};

export function startAutoUpdates({ updater, askToRestart, log }: AutoUpdateOptions): () => void {
  updater.autoDownload = true;
  // Installing on quit would skip the question; the installer is only started from quitAndInstall.
  updater.autoInstallOnAppQuit = false;
  const asked = new Set<string>();

  updater.on("update-downloaded", ({ version }) => {
    if (asked.has(version)) return;
    asked.add(version);
    void askToRestart(version).then((restart) => {
      if (restart) updater.quitAndInstall();
    });
  });
  updater.on("error", (error) => log(`Update failed: ${error.message}`));

  // A failed check is also reported as an "error" event, which logs it.
  const check = () => void updater.checkForUpdates().catch(() => undefined);
  check();
  const timer = setInterval(check, CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
}
