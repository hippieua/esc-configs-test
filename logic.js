// Pure logic of the configuration page: no DOM, no serial port. Tested with `node --test`.
// The line formats are those of the programmer firmware (usb_cmd.h, USB exchange protocols 1 and 2).

export const NAME_MAX_CHARS = 24;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE), the same as zlib.crc32. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Returns null unless the text is an even number of hex digits. */
export function fromHex(text) {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.substr(2 * i, 2), 16);
  return out;
}

/** Highest valid value of every slot: option count - 1 for an item, 0 for a slot without one. */
export function modelMaxima(model) {
  const out = model.items.map((item) => item.options.length - 1);
  while (out.length < model.slots) out.push(0);
  return out;
}

export function nameOk(name) {
  if (typeof name !== "string") return false;
  const chars = Array.from(name);
  if (chars.length < 1 || chars.length > NAME_MAX_CHARS) return false;
  if (name.startsWith(" ") || name.endsWith(" ")) return false;
  return chars.every((ch) => {
    const cp = ch.codePointAt(0);
    return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0x400 && cp <= 0x45f) || cp === 0x490 || cp === 0x491;
  });
}

/** The rules of tools/check_configs.py. Returns a list of problems, empty when the configuration is valid. */
export function checkConfig(config, model) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return ["not an object"];
  const keys = Object.keys(config).sort().join(",");
  if (keys !== "format,model,name,values") return ["keys must be exactly: format, model, name, values"];
  const problems = [];
  if (config.format !== 1) problems.push("format must be 1");
  if (config.model !== model.id) return [...problems, "another model"];
  if (!nameOk(config.name)) problems.push("name");
  const limits = modelMaxima(model);
  if (!Array.isArray(config.values) || config.values.length !== limits.length) {
    return [...problems, `values must hold ${limits.length} numbers`];
  }
  config.values.forEach((value, i) => {
    if (!Number.isInteger(value) || value < 0 || value > limits[i]) problems.push(`item ${i + 1}`);
  });
  return problems;
}

/** "<values> <name> <crc>": what follows "@put " and what "@get" returns after "@ok ". */
export function buildPayload(values, name) {
  const nameBytes = new TextEncoder().encode(name);
  const all = new Uint8Array(values.length + nameBytes.length);
  all.set(values, 0);
  all.set(nameBytes, values.length);
  return `${toHex(values)} ${toHex(nameBytes)} ${crc32(all).toString(16).padStart(8, "0")}`;
}

/**
 * Parses the reply to @get. Returns {values, name} or null when the line is not a valid "@ok" reply
 * (wrong shape, bad hex, bad UTF-8 or a checksum that does not match).
 */
export function parseGetReply(line, slots = 15) {
  const parts = line.split(" ");
  if (parts.length !== 4 || parts[0] !== "@ok") return null;
  const values = fromHex(parts[1]);
  const nameBytes = parts[2] === "-" ? new Uint8Array(0) : fromHex(parts[2]);
  if (values === null || nameBytes === null || values.length !== slots || !/^[0-9a-f]{8}$/.test(parts[3])) return null;
  const all = new Uint8Array(values.length + nameBytes.length);
  all.set(values, 0);
  all.set(nameBytes, values.length);
  if (crc32(all) !== parseInt(parts[3], 16)) return null;
  let name;
  try {
    name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
  } catch {
    return null;
  }
  return { values: Array.from(values), name };
}

/** Hex fields followed by the CRC-32 of their bytes; an empty field is "-". The shape of every protocol 2 line. */
export function buildFields(parts) {
  const total = parts.reduce((n, part) => n + part.length, 0);
  const all = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return [...parts.map((part) => (part.length ? toHex(part) : "-")), crc32(all).toString(16).padStart(8, "0")].join(" ");
}

/** "<values> <name> <file> <crc>": what follows "@put2 " and what "@get2" returns after "@ok ". */
export function buildPayload2(values, name, file) {
  const enc = new TextEncoder();
  return buildFields([Uint8Array.from(values), enc.encode(name), enc.encode(file ?? "")]);
}

/** Parses the reply to @get2. Returns {values, name, file} (file "" when none) or null when the line is not valid. */
export function parseGet2Reply(line, slots = 15) {
  const parts = line.split(" ");
  if (parts.length !== 5 || parts[0] !== "@ok" || !/^[0-9a-f]{8}$/.test(parts[4])) return null;
  const fields = parts.slice(1, 4).map((part) => (part === "-" ? new Uint8Array(0) : fromHex(part)));
  if (fields.includes(null) || fields[0].length !== slots) return null;
  if (buildFields(fields) !== parts.slice(1).join(" ").toLowerCase()) return null;
  try {
    const dec = new TextDecoder("utf-8", { fatal: true });
    return { values: Array.from(fields[0]), name: dec.decode(fields[1]), file: dec.decode(fields[2]) };
  } catch {
    return null;
  }
}

/** What follows "@wifi ". Null unless the name is 1..32 bytes and the password is empty or 8..63 bytes. */
export function buildWifiPayload(ssid, password) {
  const enc = new TextEncoder();
  const parts = [enc.encode(ssid), enc.encode(password)];
  if (parts[0].length < 1 || parts[0].length > 32) return null;
  if (parts[1].length !== 0 && (parts[1].length < 8 || parts[1].length > 63)) return null;
  if ([...parts[0], ...parts[1]].includes(0)) return null;
  return buildFields(parts);
}

/** Parses "@ok state=<word> ssid=<hex|->" into {state, ssid}, or null. */
export function parseNet(line) {
  const m = /^@ok state=([a-z]+) ssid=(-|[0-9a-f]+)$/.exec(line);
  if (!m) return null;
  const bytes = m[2] === "-" ? new Uint8Array(0) : fromHex(m[2]);
  if (bytes === null) return null;
  try {
    return { state: m[1], ssid: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return null;
  }
}

/** True when the editor holds exactly the repository's configuration: only then the device may follow its file. */
export function sameConfig(a, b) {
  return !!a && !!b && a.name === b.name && a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
}

/** Parses "@ok proto=1 fw=1.0.0 model=... busy=0 config=1" into an object, or null. */
export function parseInfo(line) {
  const parts = line.split(" ");
  if (parts[0] !== "@ok") return null;
  const out = {};
  for (const part of parts.slice(1)) {
    const eq = part.indexOf("=");
    if (eq < 1) return null;
    out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return "proto" in out && "model" in out ? out : null;
}

/** Text of a configuration file, in the layout the repository uses. */
export function configFileText(config) {
  return (
    "{\n" +
    `  "format": ${config.format},\n` +
    `  "model": ${JSON.stringify(config.model)},\n` +
    `  "name": ${JSON.stringify(config.name)},\n` +
    `  "values": [${config.values.join(", ")}]\n` +
    "}\n"
  );
}

/** Cuts incoming text into lines; keeps an unfinished tail for the next call. */
export class LineSplitter {
  constructor() {
    this.tail = "";
  }
  push(text) {
    const parts = (this.tail + text).split(/\r\n|\n|\r/);
    this.tail = parts.pop();
    if (this.tail.length > 4096) this.tail = ""; // a stream without line ends is not ours
    return parts.filter((line) => line.length > 0);
  }
}
