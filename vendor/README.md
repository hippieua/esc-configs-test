# Third-party code

| File                    | Source                                                                                        |
|-------------------------|-----------------------------------------------------------------------------------------------|
| `esptool-js-0.8.1.js`   | `package/bundle.js` of the npm package esptool-js 0.8.1 (Espressif), unchanged; Apache-2.0    |
| `esptool-js-LICENSE`    | `package/LICENSE` of the same package                                                         |

Package: https://registry.npmjs.org/esptool-js/-/esptool-js-0.8.1.tgz, integrity
`sha512-pr+CruYIBWisdrM+BkmG7RY67Torfp3dXzjUvmFdbg1Wga5n8KkH062JoFf/YOO/Gx4MRPHYyG5uejMXwSunrQ==` (checked on 2026-12-29).

SHA-256 of the bundle: `a19b9baeb7a29aeb497f60aa547c207a975d60d0f6360a3f1d5644d9beec14df`.

To update: download the package, compare its integrity value with the registry, copy `bundle.js` under the new version's name and change
the import in `flash.js`. The page loads it from here, not from a CDN.
