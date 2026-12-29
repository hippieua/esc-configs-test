// Writes the files of a release through the chip's ROM loader. The loader comes from outside (esptool-js, or a stand-in in the
// tests); this module holds the order of the steps, the checks before the first write and the meaning of every failure.
import { limit } from "./device.js";
import { UpdateError } from "./firmware.js";

const LOADER_MS = 40000;
const STALL_MS = 30000; // no progress for this long while writing: the device is gone

/** esptool-js as the loader below. The library is fetched before the device is touched. */
export async function esptoolLoader() {
  const { ESPLoader, Transport } = await import("./vendor/esptool-js-0.8.1.js");
  return (port) => {
    const transport = new Transport(port, false);
    const terminal = { clean() {}, write() {}, writeLine: (text) => console.debug("esptool:", text) };
    const loader = new ESPLoader({ transport, baudrate: 460800, terminal });
    return {
      enter: async () => {
        await loader.main();
        return { chip: loader.chip.CHIP_NAME, size: await loader.detectFlashSize() };
      },
      // The settings of the firmware's build (flash_args); the library compares the MD5 of what the flash holds afterwards.
      write: (file, onProgress) => loader.writeFlash({
        fileArray: [{ data: file.data, address: file.address }],
        flashMode: "dio", flashFreq: "80m", flashSize: "8MB", eraseAll: false, compress: true,
        reportProgress: (_, written) => onProgress(written),
      }),
      restart: () => loader.after("hard_reset"),
      close: () => transport.disconnect(),
    };
  };
}

/** Ends with the task, or with an Error when `alive` was not called for ms. */
function watched(task, ms) {
  return new Promise((resolve, reject) => {
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new Error("no progress")), ms);
    };
    alive();
    task(alive).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Writes `files` in their order through `loader` and restarts the chip. The port must be closed. Throws UpdateError:
 * "loader" (not entered), "chip" (another chip or flash size), both before any change, or "write" with touched = true.
 */
export async function flashFiles({ loader, files, onProgress = () => {}, loaderMs = LOADER_MS, stallMs = STALL_MS }) {
  const total = files.reduce((n, file) => n + file.data.length, 0);
  try {
    let found;
    try {
      found = await limit(loader.enter(), loaderMs);
    } catch (err) {
      throw new UpdateError("loader", err.message);
    }
    if (found.chip !== "ESP32-S3" || found.size !== "8MB") throw new UpdateError("chip", `${found.chip}, ${found.size}`);
    let done = 0;
    for (const file of files) {
      try {
        await watched((alive) => loader.write(file, (written) => {
          alive();
          onProgress(Math.floor((100 * (done + Math.min(written, file.data.length))) / total));
        }), stallMs);
      } catch (err) {
        throw new UpdateError("write", `${file.name}, ${err.message}`, true);
      }
      done += file.data.length;
    }
  } finally {
    // Also after a refusal: the chip goes back to the firmware it has.
    try { await limit(loader.restart(), 5000); } catch { /* the port is gone: the next step finds out */ }
    try { await limit(loader.close(), 5000); } catch { /* gone */ }
  }
}
