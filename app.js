// The configuration page: lists configurations from the repository, edits one, loads it into a programmer over Web Serial.
// All text from the repository and from the device goes into the page with textContent only.
import {
  LineSplitter, buildPayload, checkConfig, configFileText, modelMaxima, parseGetReply, parseInfo,
} from "./logic.js";
import { MODEL_ID, REPO } from "./settings.js";

const $ = (id) => document.getElementById(id);
const REPLY_TIMEOUT_MS = 3000;

let model = null;
let device = null;      // Device, when connected
let deviceConfig = null; // {values, name} as read from the device, or null
let selectedFile = null;

// ---- serial ----

class Device {
  constructor(port) {
    this.port = port;
    this.splitter = new LineSplitter();
    this.waiting = null;
    this.closed = false;
  }

  async open() {
    await this.port.open({ baudRate: 115200 });
    // Released control lines: opening the port must not reset the chip.
    try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not fatal */ }
    this.writer = this.port.writable.getWriter();
    this.readLoop();
  }

  async readLoop() {
    const decoder = new TextDecoder();
    try {
      this.reader = this.port.readable.getReader();
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const line of this.splitter.push(decoder.decode(value, { stream: true }))) {
          // Only exchange lines matter; everything else is the device log.
          if (line.startsWith("@") && this.waiting) {
            const resolve = this.waiting;
            this.waiting = null;
            resolve(line);
          }
        }
      }
    } catch { /* the cable was pulled or the port closed */ }
    this.closed = true;
    onDisconnected();
  }

  async once(line) {
    if (this.closed) throw new Error("closed");
    const reply = new Promise((resolve, reject) => {
      this.waiting = resolve;
      setTimeout(() => {
        if (this.waiting === resolve) {
          this.waiting = null;
          reject(new Error("timeout"));
        }
      }, REPLY_TIMEOUT_MS);
    });
    await this.writer.write(new TextEncoder().encode(line + "\n"));
    return reply;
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

  async close() {
    try { await this.reader?.cancel(); } catch { /* already gone */ }
    try { this.writer?.releaseLock(); } catch { /* already gone */ }
    try { await this.port.close(); } catch { /* already gone */ }
  }
}

function describe(config) {
  if (!config) return "немає";
  const name = config.name || "Без назви";
  const parts = model.items.map((item, i) => `${item.name}: ${item.options[config.values[i]] ?? config.values[i] + 1}`);
  return `${name} — ${parts.join("; ")}`;
}

async function refreshDevice() {
  const info = parseInfo(await device.exchange("@info"));
  if (!info) throw new Error("info");
  if (info.proto !== "1" && info.proto !== "2") throw new Error("proto");
  if (info.model !== model.id) throw new Error("model");
  const reply = await device.exchange("@get");
  deviceConfig = reply === "@err none" ? null : parseGetReply(reply, model.slots);
  if (reply !== "@err none" && !deviceConfig) throw new Error("get");
  $("device-fw").textContent = info.fw;
  $("device-config").textContent = describe(deviceConfig);
  $("device-info").hidden = false;
  $("device-state").textContent = "Підключено";
  $("device-state").className = "state";
}

async function connect() {
  if (device) {
    const old = device;
    device = null;
    await old.close();
    return;
  }
  let port;
  try {
    port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x303a }] });
  } catch {
    return; // the port dialog was closed
  }
  const opened = new Device(port);
  try {
    await opened.open();
    device = opened;
    await refreshDevice();
    $("connect").textContent = "Відключити";
  } catch (err) {
    device = null;
    await opened.close();
    const why = {
      timeout: "Прилад не відповідає. Можливо, у ньому стара прошивка або порт зайнятий іншою програмою.",
      model: "Цей прилад для іншої моделі ESC.",
      proto: "Прилад має новішу прошивку, ніж ця сторінка вміє.",
    }[err.message] ?? "Не вдалося підключитися до приладу.";
    $("device-state").textContent = why;
    $("device-state").className = "state bad";
  }
  updateButtons();
}

function onDisconnected() {
  device = null;
  deviceConfig = null;
  $("connect").textContent = "Підключити прилад";
  $("device-state").textContent = "Не підключено";
  $("device-state").className = "state";
  $("device-info").hidden = true;
  updateButtons();
}

// ---- editor ----

function currentConfig() {
  const values = model.items.map((_, i) => Number($(`item-${i}`).value));
  while (values.length < model.slots) values.push(0);
  return { format: 1, model: model.id, name: $("name").value, values };
}

function showConfig(config) {
  $("name").value = config.name;
  model.items.forEach((_, i) => { $(`item-${i}`).value = String(config.values[i]); });
  updateButtons();
}

function updateButtons() {
  if (!model) return;
  const config = currentConfig();
  const problems = checkConfig(config, model);
  const nameBad = problems.includes("name");
  $("problems").hidden = problems.length === 0 || $("name").value === "";
  $("problems").textContent = nameBad
    ? "Назва: від 1 до 24 знаків, латиниця, кирилиця, цифри; без пробілу на початку і в кінці."
    : "Конфігурація містить недопустимі значення.";
  $("write").disabled = !device || problems.length > 0;
  $("download").disabled = problems.length > 0;
  // Mark what differs from the device, so a write is never a surprise.
  model.items.forEach((_, i) => {
    $(`item-${i}`).closest(".field").classList.toggle("changed", !!deviceConfig && deviceConfig.values[i] !== config.values[i]);
  });
}

function showResult(kind, text) {
  const el = $("result");
  el.hidden = false;
  el.className = `banner ${kind}`;
  el.textContent = text;
}

async function writeToDevice() {
  const config = currentConfig();
  if (checkConfig(config, model).length > 0 || !device) return;
  const payload = buildPayload(config.values, config.name);
  $("write").disabled = true;
  try {
    const reply = await device.exchange("@put " + payload);
    if (reply !== "@ok") {
      const why = {
        "@err busy": "Прилад зараз працює з ESC. Дочекайтеся кінця і повторіть.",
        "@err crc": "Дані пошкоджено дорогою. Повторіть.",
        "@err value": "Прилад відхилив значення: вони не для цієї моделі ESC.",
        "@err name": "Прилад відхилив назву.",
        "@err store": "Прилад не зміг зберегти конфігурацію.",
      }[reply] ?? `Прилад відповів: ${reply}`;
      showResult("bad", `Не записано. ${why}`);
      return;
    }
    // "Written" is said only after the device returned exactly what was sent.
    const back = await device.exchange("@get");
    if (back !== "@ok " + payload) {
      showResult("bad", "Не підтверджено: прилад повернув не те, що було надіслано. Повторіть запис.");
      return;
    }
    await refreshDevice();
    showResult("good", `Записано в прилад і перевірено зворотним читанням: «${config.name}».`);
  } catch {
    showResult("bad", "Не записано: прилад не відповів. Перевірте кабель і підключіть прилад знову.");
  } finally {
    updateButtons();
  }
}

function downloadFile() {
  const config = currentConfig();
  if (checkConfig(config, model).length > 0) return;
  const url = URL.createObjectURL(new Blob([configFileText(config)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = selectedFile ?? "config.json";
  a.click();
  URL.revokeObjectURL(url);
}

function buildEditor() {
  const box = $("items");
  model.items.forEach((item, i) => {
    const label = document.createElement("label");
    label.className = "field";
    const span = document.createElement("span");
    span.textContent = item.name;
    const select = document.createElement("select");
    select.id = `item-${i}`;
    item.options.forEach((text, value) => {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = text;
      select.append(option);
    });
    select.addEventListener("change", updateButtons);
    label.append(span, select);
    box.append(label);
  });
  $("name").addEventListener("input", updateButtons);
  $("write").addEventListener("click", writeToDevice);
  $("download").addEventListener("click", downloadFile);
  $("defaults").addEventListener("click", () => {
    selectedFile = null;
    markSelected();
    const values = model.items.map((item) => item.default);
    while (values.length < model.slots) values.push(0);
    showConfig({ name: $("name").value, values });
  });
}

// ---- repository list ----

function markSelected() {
  for (const button of document.querySelectorAll("#list button")) {
    button.setAttribute("aria-pressed", String(button.dataset.file === selectedFile));
  }
}

async function loadList() {
  const api = `https://api.github.com/repos/${REPO.owner}/${REPO.name}/contents/configs?ref=${REPO.branch}`;
  try {
    const response = await fetch(api, { headers: { Accept: "application/vnd.github+json" } });
    if (!response.ok) throw new Error(String(response.status));
    const entries = (await response.json()).filter((e) => e.type === "file" && e.name.endsWith(".json"));
    const list = $("list");
    list.replaceChildren();
    let shown = 0;
    for (const entry of entries) {
      const raw = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.name}/${REPO.branch}/configs/${entry.name}`;
      let config;
      try {
        config = await (await fetch(raw, { cache: "no-store" })).json();
      } catch {
        continue;
      }
      if (checkConfig(config, model).length > 0) continue; // a file the device would refuse is not offered
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.file = entry.name;
      const name = document.createElement("span");
      name.textContent = config.name;
      const file = document.createElement("span");
      file.className = "file";
      file.textContent = entry.name;
      button.append(name, file);
      button.addEventListener("click", () => {
        selectedFile = entry.name;
        markSelected();
        showConfig(config);
      });
      li.append(button);
      list.append(li);
      shown++;
    }
    $("list-state").textContent = shown === 0 ? "У репозиторії немає придатних конфігурацій." : "";
    $("list-state").hidden = shown !== 0;
  } catch {
    $("list-state").textContent = "Не вдалося отримати список із GitHub. Конструктор і запис у прилад працюють без нього.";
    $("list-state").className = "state bad";
  }
}

// ---- start ----

async function start() {
  model = await (await fetch(`models/${MODEL_ID}.json`)).json();
  if (modelMaxima(model).length !== model.slots) throw new Error("model");
  $("model-title").textContent = model.title;
  buildEditor();
  $("defaults").click();
  if ("serial" in navigator) {
    $("connect").addEventListener("click", connect);
    navigator.serial.addEventListener("disconnect", () => device?.close());
  } else {
    $("no-serial").hidden = false;
    $("connect").disabled = true;
  }
  loadList();
}

start().catch(() => {
  $("model-title").textContent = "Не вдалося завантажити опис моделі ESC.";
});
