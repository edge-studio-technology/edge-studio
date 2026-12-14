import si from "systeminformation";

const QUERY_TIMEOUT_MS = 5000;

// Each reading is optional: a query that fails or does not answer (a missing OS tool, no sensor access) leaves it null.
async function readOptional<T>(query: () => Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([query(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), QUERY_TIMEOUT_MS); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function roundToTenth(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

/** CPU load, GPUs, disks, battery and network links. Fields are picked one by one so no serial or MAC address leaves. */
export async function readSystemHardware() {
  // Sampled before the other queries, which start helper processes (PowerShell on Windows) that would inflate it.
  const load = await readOptional(() => si.currentLoad());
  const [temperature, graphics, filesystems, battery, interfaces, stats] = await Promise.all([
    readOptional(() => si.cpuTemperature()),
    readOptional(() => si.graphics()),
    readOptional(() => si.fsSize()),
    readOptional(() => si.battery()),
    readOptional(() => si.networkInterfaces()),
    readOptional(() => si.networkStats("*"))
  ]);

  return {
    cpuLoadPercent: roundToTenth(load?.currentLoad),
    cpuTemperatureC: temperature?.main ?? null,
    gpus: graphics?.controllers.map((gpu) => ({
      vendor: gpu.vendor || null,
      model: gpu.model || null,
      memoryMb: gpu.vram ?? null,
      utilizationPercent: gpu.utilizationGpu ?? null,
      temperatureC: gpu.temperatureGpu ?? null
    })) ?? null,
    disks: filesystems?.map((disk) => ({
      mount: disk.mount,
      type: disk.type,
      sizeBytes: disk.size,
      usedBytes: disk.used,
      availableBytes: disk.available,
      usePercent: disk.use
    })) ?? null,
    battery: battery === null ? null : battery.hasBattery
      ? {
          present: true,
          percent: battery.percent,
          charging: battery.isCharging,
          acConnected: battery.acConnected,
          timeRemainingMinutes: typeof battery.timeRemaining === "number" && battery.timeRemaining >= 0 ? battery.timeRemaining : null
        }
      : { present: false },
    links: interfaces === null ? null : (Array.isArray(interfaces) ? interfaces : [interfaces])
      .filter((link) => !link.internal)
      .map((link) => {
        const traffic = stats?.find((entry) => entry.iface === link.iface);
        return {
          name: link.iface,
          type: link.type || null,
          state: link.operstate,
          speedMbps: link.speed ?? null,
          isDefault: link.default,
          rxBytes: traffic?.rx_bytes ?? null,
          txBytes: traffic?.tx_bytes ?? null
        };
      })
  };
}
