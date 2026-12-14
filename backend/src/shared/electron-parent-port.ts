/** Electron's channel to the desktop app's main process; only present when the desktop app runs the backend (ADR 0050). */
export type ElectronParentPort = {
  on(event: "message", listener: (message: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
};

export const electronParentPort = (process as NodeJS.Process & { parentPort?: ElectronParentPort }).parentPort;
