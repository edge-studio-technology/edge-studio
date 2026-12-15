import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, Menu, nativeImage, powerSaveBlocker, shell, Tray } from "electron";
import electronUpdater from "electron-updater";
import { openAppLink, secureWebPreferences } from "./appLinks.js";
import { startAutoUpdates } from "./autoUpdate.js";
import { startBackend, stopBackend, type RunningBackend } from "./backendService.js";
import { MINIMA_RPC_PORT, startMinimaNode, stopMinimaNode } from "./minimaNode.js";
import { createMinimaSupervisor, type MinimaNodeCommand } from "./minimaSupervisor.js";
import { startPublisher, stopPublisher } from "./publisherService.js";
import { loadOrCreateStoredSecret } from "./storedSecret.js";

app.setName("Edge Studio");

const resourcesRoot = app.isPackaged ? process.resourcesPath : app.getAppPath();
const platformTarget = `${process.platform}-${process.arch}`;
const userDataDir = app.getPath("userData");
const logsDir = path.join(userDataDir, "logs");
// Off until the installer is code signed, so an update is checked against the signer and not only a checksum (ADR 0050).
const AUTO_UPDATE_ENABLED = false;

let minimaSupervisor: ReturnType<typeof createMinimaSupervisor> | undefined;
let minimaRpcPassword = "";
let backend: RunningBackend | undefined;
let publisher: Electron.UtilityProcess | undefined;
let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let toldAboutTray = false;
let stopping = false;

function isAppUrl(url: string) {
  if (!backend) return false;
  try {
    return new URL(url).origin === backend.url;
  } catch {
    return false;
  }
}

// Every app window stays on the backend's origin, where the session cookie applies; links to the backend open through
// openAppLink and other web links go to the system browser.
function restrictToAppOrigin(contents: Electron.WebContents) {
  contents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) void openAppLink(url, contents.session);
    else if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Closing the window keeps Edge Studio running, so automations and marketplace deliveries continue (ADR 0050).
function openMainWindow(backendUrl: string) {
  mainWindow = new BrowserWindow({ width: 1400, height: 900, title: "Edge Studio", webPreferences: secureWebPreferences });
  mainWindow.on("close", (event) => {
    if (stopping) return;
    event.preventDefault();
    mainWindow?.hide();
    if (!toldAboutTray && process.platform === "win32") {
      toldAboutTray = true;
      tray?.displayBalloon({ title: "Edge Studio is still running", content: "Automations and marketplace deliveries continue. Quit from the tray icon." });
    }
  });
  void mainWindow.loadURL(backendUrl);
}

function createTray(iconFile: string) {
  tray = new Tray(nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 }));
  tray.setToolTip("Edge Studio");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Edge Studio", click: showMainWindow },
    { type: "separator" },
    { label: "Quit Edge Studio", click: () => app.quit() },
  ]));
  tray.on("click", showMainWindow);
}

async function askToRestartForUpdate(version: string) {
  const options = {
    type: "info" as const,
    title: "Update ready",
    message: `Edge Studio ${version} is ready to install.`,
    detail: "Edge Studio and the Minima node stop while it installs, then start again. Automations pause until then.",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
  return response === 0;
}

function logUpdate(message: string) {
  fs.appendFileSync(path.join(logsDir, "updates.log"), `${new Date().toISOString()} ${message}\n`);
}

function isMinimaNodeCommand(command: unknown): command is MinimaNodeCommand {
  return command === "report" || command === "start" || command === "restart";
}

async function startEdgeStudio() {
  minimaRpcPassword = loadOrCreateStoredSecret(userDataDir, "minima-rpc-password");
  const minimaDataDir = path.join(userDataDir, "minima");
  minimaSupervisor = createMinimaSupervisor({
    startNode: () => startMinimaNode({
      javaHome: path.join(resourcesRoot, "runtime", platformTarget, "java"),
      jarFile: path.join(resourcesRoot, "runtime", "minima", "minima.jar"),
      dataDir: minimaDataDir,
      logFile: path.join(logsDir, "minima.log"),
      rpcPassword: minimaRpcPassword,
    }),
    stopNode: (node) => stopMinimaNode(node, minimaRpcPassword),
    onReport: (node) => backend?.process.postMessage({ type: "minima-node", node }),
  });
  minimaSupervisor.start();

  const dataDir = path.join(userDataDir, "data");
  const marketplaceDeliverySecret = loadOrCreateStoredSecret(userDataDir, "marketplace-delivery-secret");
  backend = await startBackend({
    stagedDir: path.join(resourcesRoot, "staged"),
    dataDir,
    appSecret: loadOrCreateStoredSecret(userDataDir, "app-secret"),
    minimaRpcPort: MINIMA_RPC_PORT,
    minimaRpcPassword,
    // Minima runs in its data folder and resolves the backend's `backups/` paths against it.
    minimaBackupsDir: path.join(minimaDataDir, "backups"),
    marketplaceDeliverySecret,
    logFile: path.join(logsDir, "backend.log"),
  });
  backend.process.on("message", (message: { type?: unknown; command?: unknown }) => {
    if (message?.type === "minima-node-command" && isMinimaNodeCommand(message.command)) minimaSupervisor?.handleCommand(message.command);
  });
  // The node's first report and the backend's start-up request both came before this listener existed.
  minimaSupervisor.handleCommand("report");

  // Like the Pi (ADR 0049), the publisher always runs and stays idle until Edge Studio is connected to the marketplace.
  publisher = await startPublisher({
    publisherDir: path.join(resourcesRoot, "runtime", "publisher"),
    backendUrl: backend.url,
    deliverySecret: marketplaceDeliverySecret,
    dataDir,
    logFile: path.join(logsDir, "publisher.log"),
  });

  createTray(path.join(resourcesRoot, "staged", "frontend", "es_logo", "png", "es-logo-purple.png"));
  // Lets the screen sleep but not the system, so the node, automations and the publisher stay reachable.
  powerSaveBlocker.start("prevent-app-suspension");
  openMainWindow(backend.url);
  if (AUTO_UPDATE_ENABLED && app.isPackaged) {
    startAutoUpdates({ updater: electronUpdater.autoUpdater, askToRestart: askToRestartForUpdate, log: logUpdate });
  }
}

async function stopEdgeStudio() {
  if (publisher) await stopPublisher(publisher);
  if (backend) await stopBackend(backend.process);
  await minimaSupervisor?.stop();
}

if (!app.requestSingleInstanceLock() || process.argv.includes("--quit")) {
  app.quit();
} else {
  // Starting Edge Studio again opens the running app; with --quit it stops it (used by scripts and installers).
  app.on("second-instance", (_event, argv) => {
    if (argv.includes("--quit")) app.quit();
    else showMainWindow();
  });
  app.on("activate", showMainWindow);

  app.on("web-contents-created", (_event, contents) => restrictToAppOrigin(contents));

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
