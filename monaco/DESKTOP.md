# Windows desktop build

Run `npm run build:desktop` from this directory. The portable Windows x64 executable is written to `release/Monaco-Starter-1.0.0-portable-x64.exe` (the version follows `package.json`). It contains Electron and the application; no Node.js installation or web server is required to run it. The portable launcher extracts its bundled files temporarily when started.

The executable is unsigned and uses the default Electron icon. Windows may show a SmartScreen warning. The desktop app currently uses the same browser-style file picker and downloads as the web app: downloading an edited file does not overwrite its original.

Run `npm test` to execute the same feature suite in headless browser mode and hidden Electron application mode, with separate renderer coverage reports. Desktop feature tests launch the Electron entry point with an instrumented renderer; they do not exercise the portable executable's self-extraction wrapper.

## pi-gui

The desktop-only pi-gui tab runs a Pi RPC session in a selected native-dialog folder. Sessions use `--mode rpc --no-session`: conversations are in memory per tab, are not restored on restart, and do not write session files. Assistant text streams into the transcript as it arrives, then the final message replaces the streamed text; thinking is not displayed. Interactive extension dialogs are unsupported: they are cancelled and shown as transcript notes.

`PI_COMMAND` overrides the executable for testing. The deterministic `tests/pi-fake.cjs` accepts REJECT:, CRASH:, HANG:, SLOW:, and UI: prompt prefixes.

Real-harness discovery and launch are covered by this manual smoke test, not the credential-free automated suite: open a pi-gui tab, pick a repository, submit a prompt and observe the response. Open a second tab and check independent conversations, change a tab directory, and close a tab during a run.
