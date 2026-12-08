# Windows desktop build

Run `npm run build:desktop` from this directory. The portable Windows x64 executable is written to `release/Monaco-Starter-1.0.0-portable-x64.exe` (the version follows `package.json`). It contains Electron and the application; no Node.js installation or web server is required to run it. The portable launcher extracts its bundled files temporarily when started.

The executable is unsigned and uses the default Electron icon. Windows may show a SmartScreen warning. The desktop app currently uses the same browser-style file picker and downloads as the web app: downloading an edited file does not overwrite its original.

Run `npm test` to execute the same feature suite in headless browser mode and hidden Electron application mode, with separate renderer coverage reports. Desktop feature tests launch the Electron entry point with an instrumented renderer; they do not exercise the portable executable's self-extraction wrapper.
