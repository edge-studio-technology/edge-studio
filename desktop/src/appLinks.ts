import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, shell, type Session } from "electron";

export const secureWebPreferences = { contextIsolation: true, sandbox: true, nodeIntegration: false };

function pdfFileName(contentDisposition: string | null) {
  const name = contentDisposition?.match(/filename="([^"]+)"/)?.[1] ?? "edge-studio-report.pdf";
  return path.basename(name).replace(/[^\w.-]/g, "_");
}

/**
 * Opens a link to the app's own backend. PDFs (such as verification reports) are fetched with the app's session and
 * opened in the system PDF viewer, where their web links work; Electron's built-in viewer ignores link clicks.
 * Anything else opens in a new app window.
 */
export async function openAppLink(url: string, session: Session): Promise<void> {
  try {
    const cookies = await session.cookies.get({ url });
    const response = await fetch(url, {
      headers: { Cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") },
    });

    if (response.ok && response.headers.get("content-type")?.startsWith("application/pdf")) {
      const folder = path.join(app.getPath("temp"), "Edge Studio");
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, pdfFileName(response.headers.get("content-disposition")));
      fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
      const openError = await shell.openPath(file);
      if (openError) throw new Error(openError);
      return;
    }

    const window = new BrowserWindow({ width: 1000, height: 800, webPreferences: secureWebPreferences });
    await window.loadURL(url);
  } catch (error) {
    dialog.showErrorBox("Edge Studio could not open the link", error instanceof Error ? error.message : String(error));
  }
}
