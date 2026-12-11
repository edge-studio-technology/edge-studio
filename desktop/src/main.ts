import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, dialog, shell } from "electron";
import { startBackend, stopBackend, type RunningBackend } from "./backendService.js";
import { MINIMA_RPC_PORT, startMinimaNode, stopMinimaNode } from "./minimaNode.js";
import { loadOrCreateStoredSecret } from "./storedSecret.js";

app.setName("Edge Studio");

const resourcesRoot = app.isPackaged ? process.resourcesPath : app.getAppPath();
const platformTarget = `${process.platform}-${process.arch}`;
const userDataDir = app.getPath("userData");
const logsDir = path.join(userDataDir, "logs");

let minimaNode: ChildProcess | undefined;
let minimaRpcPassword = "";
let backend: RunningBackend | undefined;
let stopping = false;

function openMainWindow(backendUrl: string) {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "Edge Studio",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });

  const isAppUrl = (url: string) => new URL(url).origin === backendUrl;
  window.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  void window.loadURL(backendUrl);
}

async function startEdgeStudio() {
  minimaRpcPassword = loadOrCreateStoredSecret(userDataDir, "minima-rpc-password");
  minimaNode = startMinimaNode({
    javaHome: path.join(resourcesRoot, "runtime", platformTarget, "java"),
    jarFile: path.join(resourcesRoot, "runtime", "minima", "minima.jar"),
    dataDir: path.join(userDataDir, "minima"),
    logFile: path.join(logsDir, "minima.log"),
    rpcPassword: minimaRpcPassword,
  });

  backend = await startBackend({
    stagedDir: path.join(resourcesRoot, "staged"),
    dataDir: path.join(userDataDir, "data"),
    appSecret: loadOrCreateStoredSecret(userDataDir, "app-secret"),
    minimaRpcPort: MINIMA_RPC_PORT,
    minimaRpcPassword,
    logFile: path.join(logsDir, "backend.log"),
  });

  openMainWindow(backend.url);
}

async function stopEdgeStudio() {
  if (backend) await stopBackend(backend.process);
  if (minimaNode) await stopMinimaNode(minimaNode, minimaRpcPassword);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.on("before-quit", (event) => {
    if (stopping) return;
    stopping = true;
    event.preventDefault();
    void stopEdgeStudio().finally(() => app.exit(0));
  });

  app.whenReady().then(startEdgeStudio).catch((error: unknown) => {
    dialog.showErrorBox("Edge Studio could not start", error instanceof Error ? error.message : String(error));
    app.quit();
  });
}
