# Windows desktop build

Run `npm run build:desktop` from this directory. The portable Windows x64 executable is written to `release/Monaco-Starter-1.0.0-portable-x64.exe` (the version follows `package.json`). It contains Electron and the application; no Node.js installation or web server is required to run it. The portable launcher extracts its bundled files temporarily when started.

The executable is unsigned and uses the default Electron icon. Windows may show a SmartScreen warning. The desktop app currently uses the same browser-style file picker and downloads as the web app: downloading an edited file does not overwrite its original.

Run `npm test` to execute the same feature suite in headless browser mode and hidden Electron application mode, with separate renderer coverage reports. Desktop feature tests launch the Electron entry point with an instrumented renderer; they do not exercise the portable executable's self-extraction wrapper.

## pi-gui

The desktop-only pi-gui tab runs a Pi RPC session in a selected native-dialog folder. Sessions use `--mode rpc --no-session`: conversations are in memory per tab, are not restored on restart, and do not write session files. Assistant text streams into the transcript as it arrives, then the final message replaces the streamed text; thinking is not displayed. Interactive extension dialogs are unsupported: they are cancelled and shown as transcript notes.

Send starts a run; Stop requests an abort and waits for idle. During a run, Steer queues a message for the next turn, while Follow-up queues one for after the agent finishes its current work. The queue indicator shows pending counts and Clear queue discards pending messages. Model and thinking selectors configure the session; token, cost, and context statistics refresh after each settled run, with unavailable values shown as –. Retry, compaction, and bounded tool and bash progress appear in the transcript.

Built-in TUI slash commands such as `/settings` and `/help` are not supported by RPC mode; they do not open the terminal UI in pi-gui. Stage 2–3 capabilities such as session history, interactive extension dialogs, and rich tool interaction remain unsupported.

`PI_COMMAND` overrides the executable for testing. The deterministic `tests/pi-fake.cjs` accepts REJECT:, CRASH:, HANG:, SLOW:, UI:, RETRY:, COMPACT:, TOOLS:, and BASH: prompt prefixes.

Real-harness discovery and launch are covered by this manual smoke test, not the credential-free automated suite: open a pi-gui tab, pick a repository, submit a prompt and observe the response; check model and thinking selection, statistics, and Stop, Steer, Follow-up, and Clear queue during a longer run. Open a second tab and check independent conversations, change a tab directory, and close a tab during a run.
