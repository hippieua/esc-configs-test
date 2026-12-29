// Pure logic of the firmware update over USB: which release, which files, what to offer. No DOM, no serial port.

export const PROJECT = "esc_programmer";
const CHIP_ID_ESP32S3 = 9;

/**
 * The files of a release and where they go: the layout of the programmer's firmware/partitions.csv. In writing order: the
 * application first, so that a device running from the second slot keeps its old firmware until the new one is complete.
 * 0x9000..0xEFFF (stored configuration and Wi-Fi) belongs to none of them.
 */
export const FILES = [
  { name: "esc_programmer.bin", address: 0x20000, room: 0x300000 },
  { name: "ota_data_initial.bin", address: 0xf000, room: 0x2000 },
  { name: "partition-table.bin", address: 0x8000, room: 0x1000 },
  { name: "bootloader.bin", address: 0x0, room: 0x8000 },
];

/** An expected failure with a code the page has a text for. `touched`: the device's flash may have been changed. */
export class UpdateError extends Error {
  constructor(code, detail = "", touched = false) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.touched = touched;
  }
}

/** "1.2.3" into [1, 2, 3], or null. */
export function parseVersion(text) {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(text ?? "");
  return m ? m.slice(1).map(Number) : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer; null when either is not a version. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** GitHub's answer to releases/latest into {version, tag, files}, or {version, error: "files"}, or {error: "release"}. */
export function readRelease(data) {
  const tag = data?.tag_name;
  const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : "";
  if (!parseVersion(version) || !Array.isArray(data.assets)) return { error: "release" };
  const files = [];
  for (const file of FILES) {
    const asset = data.assets.find((a) => a?.name === file.name);
    const digest = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "");
    if (!digest || !Number.isInteger(asset.size) || asset.size < 1 || asset.size > file.room) return { version, error: "files" };
    files.push({ name: file.name, address: file.address, size: asset.size, sha256: digest[1] });
  }
  return { version, tag, files };
}

/** What the page may offer: {action: "update" | "install" | "none", reason}. `info`: the device's @info answer, null when silent. */
export function decide(info, release) {
  if (!release || release.error) return { action: "none", reason: release?.error === "files" ? "files" : "release" };
  if (!info) return { action: "install", reason: "silent" };
  if (info.busy !== "0") return { action: "none", reason: "busy" };
  const order = compareVersions(info.fw, release.version);
  if (order === null) return { action: "none", reason: "version" };
  if (order < 0) return { action: "update", reason: "older" };
  return { action: "none", reason: order === 0 ? "current" : "newer" };
}

/** Version and project name from an application image's descriptor, or null when it is not an ESP32-S3 application. */
export function readAppImage(bytes) {
  if (bytes.length < 288 || bytes[0] !== 0xe9) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(12, true) !== CHIP_ID_ESP32S3 || view.getUint32(32, true) !== 0xabcd5432) return null;
  const text = (at) => {
    const field = bytes.subarray(at, at + 32);
    const end = field.indexOf(0);
    return new TextDecoder().decode(end < 0 ? field : field.subarray(0, end));
  };
  return { version: text(48), project: text(80) };
}

export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Downloads every file of the release and checks it. Throws UpdateError; the device is not involved. */
export async function downloadRelease(release, fetchFn) {
  return Promise.all(release.files.map(async (file) => {
    let data;
    try {
      const response = await fetchFn(`/api/firmware/${release.tag}/${file.name}`);
      if (!response.ok) throw new Error(`status ${response.status}`);
      data = new Uint8Array(await response.arrayBuffer());
    } catch (err) {
      throw new UpdateError("download", `${file.name}, ${err.message}`);
    }
    if (data.length !== file.size || (await sha256Hex(data)) !== file.sha256) throw new UpdateError("checksum", file.name);
    if (file.name === FILES[0].name) {
      const app = readAppImage(data);
      if (!app || app.project !== PROJECT || app.version !== release.version) throw new UpdateError("image", file.name);
    }
    return { name: file.name, address: file.address, data };
  }));
}
