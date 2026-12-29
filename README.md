# ESC configurations (test)

Test repository for the Hobbywing ESC programmer: configuration files, the model description, and the page that loads a
configuration into a programmer over Web Serial.

| Path                      | Content                                                                                       |
|---------------------------|-----------------------------------------------------------------------------------------------|
| `configs/*.json`          | One configuration per file                                                                    |
| `models/*.json`           | Items, options and limits of an ESC model                                                     |
| `index.html`, `app.js`    | The page (Chrome or Edge on a computer; Web Serial is required)                               |
| `logic.js`                | Line formats and checks shared by the page and its tests                                      |
| `device.js`               | The serial port of a programmer: exchange, closing, finding the port again                    |
| `firmware.js`, `flash.js` | Firmware update over USB: choice and checks of the release, writing through the chip's loader |
| `vendor/`                 | esptool-js (Espressif), unchanged; source and checksums in its README                         |
| `worker.js`               | The Worker: connects the two functions below to the page's host                               |
| `save.js`                 | `POST /api/save` opens a pull request with one file                                           |
| `release-proxy.js`        | `GET /api/firmware/<tag>/<file>` passes a file of our releases through                        |
| `wrangler.jsonc`          | Hosting on Cloudflare (Worker with static assets, behind Access)                              |
| `tools/check_configs.py`  | The check run on every pull request                                                           |
| `tools/serve_local.py`    | The page on this computer, with the firmware files but without saving                         |

Checks: `python tools/check_configs.py`, `python -m unittest discover -s tests`, `node --test`.

Local run: `python tools/serve_local.py`, then open `http://localhost:8000/`.

## Firmware update over USB

The page offers the latest release when it is newer than the device's firmware, and installs it on a programmer that does not answer
after the operator's confirmation. A release must hold four files: `esc_programmer.bin`, `ota_data_initial.bin`, `partition-table.bin`,
`bootloader.bin`, all from one build. The stored configuration and Wi-Fi are not written. The design is in the firmware repository:
`docs/design/2026-12-29-portal-firmware-update-design.md`.
