import assert from "node:assert/strict";
import { test } from "node:test";

import { Device, findPort, limit, openDevice, sendToLoader, waitForFirmware } from "../device.js";

/** A port like Chrome's. mode "firmware" answers; "silent" never takes a byte until it is sent into its loader, and close() waits. */
class FakePort {
  constructor(mode, { failOpens = 0, reply = "@ok proto=2 fw=1.1.4 model=m busy=0 config=1" } = {}) {
    Object.assign(this, { mode, failOpens, reply, connected: true, opened: 0, inLoader: false, signals: [], isOpen: false });
  }
  getInfo() { return { usbVendorId: 0x303a }; }
  async open() {
    if (this.isOpen) throw new Error("already open");
    if (this.failOpens-- > 0) throw new Error("Failed to open serial port.");
    this.isOpen = true;
    this.opened++;
    this.drained = new Promise((resolve) => { this.drain = resolve; });
    this.readable = new ReadableStream({ start: (c) => { this.out = c; } });
    this.pending = false;
    this.writable = new WritableStream({
      write: async (bytes) => {
        if (this.mode === "silent" && !this.inLoader) { this.pending = true; await this.drained; this.pending = false; return; }
        if (this.mode === "firmware" && new TextDecoder().decode(bytes) === "@info\n") this.say(`I (1) log\r\n${this.reply}\r\n`);
      },
    });
  }
  say(text) { this.out.enqueue(new TextEncoder().encode(text)); }
  async setSignals(s) {
    if (!this.isOpen) throw new Error("closed");
    this.signals.push([s.dataTerminalReady, s.requestToSend]);
    if (this.signals.slice(-3).join("|") === "true,false|false,true|false,false") { this.inLoader = true; this.drain(); }
  }
  async close() {
    if (this.readable.locked || this.writable.locked) throw new TypeError("locked");
    if (this.pending) await this.drained;
    this.isOpen = false;
  }
}
const serialOf = (...ports) => ({ getPorts: async () => ports });

test("an answering device: exchange, close, no reset", async () => {
  const port = new FakePort("firmware");
  let lost = 0;
  const device = new Device(port, () => lost++);
  await device.open();
  assert.match(await device.exchange("@info"), /fw=1\.1\.4/);
  await device.close();
  assert.equal(port.isOpen, false);
  assert.equal(port.inLoader, false);
  assert.equal(lost, 0);
});

test("a silent chip: the exchange ends, and so does closing", async () => {
  const port = new FakePort("silent");
  const device = new Device(port);
  await device.open();
  await assert.rejects(device.once("@info", 50), /timeout/);
  await limit(device.close(), 3000);
  assert.equal(port.isOpen, false);
  assert.equal(port.inLoader, true);
});

test("a lost port ends the exchange at once and is reported", async () => {
  const port = new FakePort("silent");
  let lost = 0;
  const device = new Device(port, () => lost++);
  await device.open();
  const reply = device.once("@info", 5000);
  port.out.error(new Error("device lost"));
  port.drain();
  await assert.rejects(reply, /closed/);
  assert.equal(lost, 1);
  await device.close();
});

test("the port is found again only when there is no doubt", async () => {
  const [a, b] = [new FakePort("firmware"), new FakePort("firmware")];
  assert.equal(await findPort(serialOf(a, b), b), b);
  b.connected = false;
  assert.equal(await findPort(serialOf(a, b), b), a);
  assert.equal(await findPort(serialOf(a, new FakePort("firmware")), b), null);
  assert.equal(await findPort({ getPorts: async () => [{ connected: true, getInfo: () => ({ usbVendorId: 1 }) }] }, b), null);
});

test("opening is tried again while the chip restarts, and gives up in time", async () => {
  const port = new FakePort("silent", { failOpens: 3 });
  const device = await openDevice(serialOf(port), port, 2000);
  assert.equal(port.opened, 1);
  await device.close();
  await assert.rejects(openDevice(serialOf(new FakePort("silent", { failOpens: 1000 })), null, 200), /port/);
});

test("a silent chip is left in its loader with the port closed", async () => {
  const port = new FakePort("silent", { failOpens: 1 });
  assert.equal(await sendToLoader(serialOf(port), port, 3000), port);
  assert.equal(port.inLoader, true);
  assert.equal(port.isOpen, false);
});

test("after a restart only a real answer counts", async () => {
  const port = new FakePort("firmware", { failOpens: 2 });
  const { device, info } = await waitForFirmware(serialOf(port), port, 3000);
  assert.equal(info.fw, "1.1.4");
  await device.close();
  await assert.rejects(waitForFirmware(serialOf(new FakePort("firmware", { reply: "@err syntax" })), null, 300), /timeout|port/);
});
