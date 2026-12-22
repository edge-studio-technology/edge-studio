import os from "node:os";
import si from "systeminformation";

/**
 * Memory the system can hand to programs now. On macOS `os.freemem()` counts only free pages and leaves out inactive
 * and purgeable memory the system reclaims on demand, so a Mac looks almost full; systeminformation counts it.
 */
export async function readAvailableMemoryBytes(): Promise<number> {
  if (os.platform() !== "darwin") return os.freemem();
  try {
    const { available } = await si.mem();
    return available > 0 ? available : os.freemem();
  } catch {
    return os.freemem();
  }
}
