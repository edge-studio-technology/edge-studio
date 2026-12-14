import fs from "node:fs";
import path from "node:path";
import { utilityProcess, type UtilityProcess } from "electron";
import { tryLoopbackPort } from "./backendService.js";

type PublisherOptions = {
  publisherDir: string;
  backendUrl: string;
  deliverySecret: string;
  dataDir: string;
  logFile: string;
};

/**
 * Runs the marketplace publisher (delivery service) in managed mode: it reads its files, streams, sources and relay
 * credential from the backend, and buyers reach it through the marketplace relay, so it listens only on 127.0.0.1.
 */
export async function startPublisher(options: PublisherOptions): Promise<UtilityProcess> {
  const port = await tryLoopbackPort(0);
  if (port === null) throw new Error("No free port on 127.0.0.1 for the marketplace publisher.");
  fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
  const log = fs.createWriteStream(options.logFile, { flags: "a" });

  const publisher = utilityProcess.fork(path.join(options.publisherDir, "dist", "publisher-main.js"), [], {
    serviceName: "Edge Studio marketplace publisher",
    cwd: options.publisherDir,
    stdio: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      EDGE_STUDIO_URL: options.backendUrl,
      EDGE_STUDIO_DELIVERY_SECRET: options.deliverySecret,
      QUEST_DELIVERIES_DIR: path.join(options.dataDir, "marketplace-deliveries"),
    },
  });
  publisher.stdout?.pipe(log);
  publisher.stderr?.pipe(log);
  return publisher;
}

/** The publisher keeps no state on disk, so stopping it is a plain kill. */
export async function stopPublisher(publisher: UtilityProcess): Promise<void> {
  if (publisher.pid === undefined) return;
  const exited = new Promise<void>((resolve) => publisher.once("exit", () => resolve()));
  publisher.kill();
  await exited;
}
