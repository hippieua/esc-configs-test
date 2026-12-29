// The serial port of a programmer: one exchange at a time, and a close that ends whatever state the chip is in.
// No DOM. `serial` is navigator.serial, or a stand-in in the tests.
import { LineSplitter, parseInfo } from "./logic.js";

const REPLY_TIMEOUT_MS = 3000;
export const USB_VENDOR = 0x303a;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The promise's result, or an Error("timeout") after ms. The promise itself goes on: it cannot be stopped. */
export function limit(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Restarts the chip into its ROM loader: the signal sequence of the USB-JTAG port. No BOOT button. */
export async function enterLoader(port) {
  const set = (dtr, rts) => limit(port.setSignals({ dataTerminalReady: dtr, requestToSend: rts }), 1000);
  await set(false, false);
  await sleep(100);
  await set(true, false);
  await sleep(100);
  await set(false, true);
  await sleep(100);
  await set(false, false);
  await sleep(300);
}

export class Device {
  constructor(port, onLost = () => {}) {
    this.port = port;
    this.onLost = onLost;
    this.splitter = new LineSplitter();
    this.waiting = null;
    this.pendingWrites = 0;
    this.closing = false;
    this.closed = false;
  }

  async open() {
    await limit(this.port.open({ baudRate: 115200 }), 5000);
    // Released control lines: opening the port must not reset the chip.
    try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not fatal */ }
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this.loop = this.readLoop();
  }

  async readLoop() {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const line of this.splitter.push(decoder.decode(value, { stream: true }))) {
          // Only exchange lines matter; everything else is the device log.
          if (line.startsWith("@")) this.waiting?.resolve(line);
        }
      }
    } catch { /* the cable was pulled or the chip restarted */ }
    this.closed = true;
    this.waiting?.reject(new Error("closed"));
    if (!this.closing) this.onLost();
  }

  async once(line, ms = REPLY_TIMEOUT_MS) {
    if (this.closed) throw new Error("closed");
    const reply = new Promise((resolve, reject) => { this.waiting = { resolve, reject }; });
    reply.catch(() => {}); // may be rejected after the time limit, when nobody waits any more
    // Not awaited: a chip without a running firmware never takes the bytes, and the write never ends.
    this.pendingWrites++;
    this.writer.write(new TextEncoder().encode(line + "\n")).then(() => { this.pendingWrites--; }, () => {});
    try {
      return await limit(reply, ms);
    } finally {
      this.waiting = null;
    }
  }

  /** One retry: the chip may still be starting right after the port was opened. */
  async exchange(line) {
    try {
      return await this.once(line);
    } catch (err) {
      if (err.message !== "timeout") throw err;
      return this.once(line);
    }
  }

  /** Every step is limited. With bytes the chip has not taken, close() would never end: its loader takes them. */
  async close() {
    if (this.closing) return;
    this.closing = true;
    if (this.pendingWrites > 0 && !this.closed) {
      try { await enterLoader(this.port); } catch { /* gone */ }
    }
    try { await limit(this.reader.cancel(), 2000); } catch { /* gone */ }
    try { await limit(this.loop, 2000); } catch { /* gone */ }
    try { this.reader.releaseLock(); } catch { /* gone */ }
    try { this.writer.releaseLock(); } catch { /* gone */ }
    try { await limit(this.port.close(), 4000); } catch { /* gone */ }
  }
}

/**
 * The port to use after the chip restarted: the same one, or the only programmer there is.
 * With several and the known one absent it does not guess: null.
 */
export async function findPort(serial, known) {
  const ports = (await serial.getPorts()).filter((p) => p.connected !== false && p.getInfo().usbVendorId === USB_VENDOR);
  if (ports.includes(known)) return known;
  return ports.length === 1 ? ports[0] : null;
}

/** Opens the programmer's port, trying again: a chip without a firmware restarts every 2.6 s and its port goes for 0.2 s. */
export async function openDevice(serial, known, ms, onLost) {
  const end = Date.now() + ms;
  do {
    const port = await findPort(serial, known);
    if (port) {
      const device = new Device(port, onLost);
      try {
        await device.open();
        return device;
      } catch { /* gone again, or held by another program */ }
    }
    await sleep(50);
  } while (Date.now() < end);
  throw new Error("port");
}

/** Leaves a chip that does not answer in its loader, with the port closed. Returns the port. */
export async function sendToLoader(serial, known, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const device = await openDevice(serial, known, Math.max(end - Date.now(), 0));
    let done = false;
    try {
      await enterLoader(device.port);
      done = true;
    } catch { /* the port went away: next round */ }
    await device.close();
    if (done) return device.port;
  }
  throw new Error("port");
}

/** Waits for a firmware that answers @info after a restart. Returns {device, info}. */
export async function waitForFirmware(serial, known, ms, onLost) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const device = await openDevice(serial, known, Math.max(end - Date.now(), 0), onLost);
    try {
      const info = parseInfo(await device.once("@info"));
      if (info) return { device, info };
    } catch { /* still starting */ }
    await device.close();
    await sleep(300);
  }
  throw new Error("timeout");
}
