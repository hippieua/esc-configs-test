# ESC configurations (test)

Test repository for the Hobbywing ESC programmer: configuration files, the model description, and the page that loads a
configuration into a programmer over Web Serial.

| Path                       | Content                                                                    |
|----------------------------|----------------------------------------------------------------------------|
| `configs/*.json`           | One configuration per file                                                 |
| `models/*.json`            | Items, options and limits of an ESC model                                  |
| `index.html`, `app.js`     | The page (Chrome or Edge on a computer; Web Serial is required)            |
| `logic.js`                 | Line formats and checks shared by the page and its tests                   |
| `worker.js`, `save.js`     | The save function: `POST /api/save` opens a pull request with one file     |
| `wrangler.jsonc`           | Hosting on Cloudflare (Worker with static assets, behind Access)           |
| `tools/check_configs.py`   | The check run on every pull request                                        |

Checks: `python tools/check_configs.py`, `python -m unittest discover -s tests`, `node --test`.

Local run: `python -m http.server 8000`, then open `http://localhost:8000/`.
