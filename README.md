# Artyplexer

<p align="center">
  <img src="assets/artyplexer.svg" alt="Artyplexer app icon" width="96" height="96">
</p>

**English (US)** · [Português (Brasil)](README.pt-BR.md)

![Electron 45](https://img.shields.io/badge/Electron-45-47848F?logo=electron)
![Chromium 156](https://img.shields.io/badge/Chromium-156-356AC3)
![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![Svelte 4](https://img.shields.io/badge/Svelte-4-FF3E00?logo=svelte&logoColor=white)
![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Vite 5](https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?logo=githubactions&logoColor=white)

Artyplexer brings WhatsApp, Telegram, Discord, Slack, and other web services together in a single desktop window. Each service has its own persistent session. The interface defaults to US English and includes a Brazilian Portuguese translation.

- Press `Ctrl+K` to search for services or `Ctrl+1` through `Ctrl+9` to switch directly. Drag sidebar icons to change their order.
- Press `Ctrl+J` to open downloads or `Ctrl+Shift+B` to toggle the navigation bar.
- Hibernate a service from its context menu to free resources. Automatic hibernation is off by default and its timeout can be configured in Settings.

## Stack

| Layer | Technologies | Responsibility |
| --- | --- | --- |
| Desktop app ([`electron/`](electron/)) | Electron 45, Chromium 156, JavaScript, and embedded Node.js | Windows, system tray, webviews, per-service sessions, and IPC |
| Interface ([`frontend/`](frontend/)) | Svelte 4, TypeScript 5, Vite 5, and CSS | Sidebar, navigation, settings, downloads, and translation catalogs |
| Media store ([`electron-src/media-backend.ts`](electron-src/media-backend.ts)) | TypeScript (strict, Node.js/Electron main process) | Temporary media storage with 7-day retention, in-process (no sidecar binary) |
| Development tools | Node.js 22, npm, TypeScript, and svelte-check | Dependency installation, type checking, and testing |
| Packaging and CI | electron-builder 26 and GitHub Actions | DEB packages for Linux and NSIS installers for Windows |

## Development

Install Node.js 22 with npm.

```sh
npm ci
npm --prefix frontend ci
npm run build
npm start
```

```sh
npm run typecheck
npm --prefix frontend run check
npm run test:unit
npm test
```

`npm test` runs the unit tests (data migration, media backend, and `.deb` verification) and an Electron smoke test with a temporary profile. The smoke test needs a graphical session.

## Packaging and installation

The packaged app icon is always regenerated from [`assets/artyplexer.svg`](assets/artyplexer.svg) at build time (`npm run build-icon`, via the bundled `@resvg/resvg-js` — no system SVG converter needed), producing `build/icon.png` plus the hicolor size set in `build/icons/` that electron-builder installs into the `.deb`. The same regeneration also runs as an electron-builder `beforePack` hook, so even a direct `electron-builder` invocation cannot package a stale icon. Likewise, electron-builder regenerates the `.desktop` entry from `package.json` on every build, and an `artifactBuildCompleted` hook (`npm run verify-deb`) fails the build if the `.deb` does not contain that fresh `.desktop` file and the full icon set. The Windows build is verified the same way: the NSIS installer and the unpacked app `.exe` must embed the icon rendered from the same SVG (`npm run verify-win`).

- **Linux** · `npm run dist` generates a `.deb` file in `dist/`. Install or upgrade it with `sudo apt install ./dist/artyplexer_*.deb`. For a per-user installation, run `npm run pack` followed by `./scripts/install-user.sh`.
- **Windows** · `npm run dist:win` generates an NSIS installer in `dist/`.

The [Build Installers](https://github.com/emilianomsilva/artyplexer/actions/workflows/build.yml) workflow builds packages for Linux x64 (`.deb`) and Windows x64 (`.exe`).

On Linux systems that restrict user namespaces, use the system package or set `ARTYPLEXER_CHROME_SANDBOX` for the per-user installer to the path of a compatible, root-owned Chromium helper with the setuid bit enabled.

## Local data

On Linux the app stores settings and data in `${XDG_DATA_HOME:-~/.local/share}/artyplexer/data` and Chromium profiles in `${XDG_CONFIG_HOME:-~/.config}/artyplexer/electron`. Set `ARTYPLEXER_DATA_DIR` to run with an isolated profile.

On first launch, Artyplexer can import settings, icons, temporary media, and session partitions from an Ironplexer installation. Close Ironplexer before importing.
