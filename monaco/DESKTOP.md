# Windows desktop build

Run `npm run build:desktop` from this directory. The portable Windows x64 executable is written to `release/Monaco-Starter-1.0.0-portable-x64.exe` (the version follows `package.json`). It contains Electron and the application; no Node.js installation or web server is required to run it. The portable launcher extracts its bundled files temporarily when started.

The executable is unsigned and uses the default Electron icon. Windows may show a SmartScreen warning. The desktop app currently uses the same browser-style file picker and downloads as the web app: downloading an edited file does not overwrite its original.

Run `npm test` to execute the same feature suite in headless browser mode and hidden Electron application mode, with separate renderer coverage reports. Desktop feature tests launch the Electron entry point with an instrumented renderer; they do not exercise the portable executable's self-extraction wrapper.

## pi-gui

The desktop-only pi-gui tab runs a Pi RPC session in a selected native-dialog folder. Sessions persist as JSONL under the application userData `pi-sessions` directory. New, Resume�, Fork from�, Clone and Name� manage sessions; Resume lists app-owned session files. In desktop tests only, `PI_SESSION_DIR` overrides this directory. If a session change succeeds but history reload fails, the old transcript remains visible with a History error; it may no longer represent the active session. Assistant text streams into the transcript as it arrives, then the final message replaces the streamed text.

Send starts a run; Stop requests an abort and waits for idle. During a run, Steer queues a message for the next turn, while Follow-up queues one for after the agent finishes its current work. The queue indicator shows pending counts and Clear queue discards pending messages. Model and thinking selectors configure the session; token, cost, and context statistics refresh after each settled run, with unavailable values shown as –. Retry, compaction, and bounded tool and bash progress appear in the transcript.

Built-in TUI slash commands such as `/settings` and `/help` are not supported by RPC mode; they do not open the terminal UI in pi-gui.

Drag the horizontal handle above the prompt upward or downward to resize the editor, or focus it and use the arrow keys (24 pixels per step; Enter or Escape leaves the handle). The prompt is clamped to at least 60 pixels and at most 75% of the pi view height; a view resize re-clamps the chosen height. This size is only retained for the lifetime of the tab and is not persisted.

### Transcript blocks

Reply blocks match the prompt editor's font size; other block kinds use the compact size.

The transcript is a scrollable stack of dedicated read-only editors for note, user, thinking, tool and reply blocks. Tool and streaming updates change their own editor; the final reply replaces streamed text. At most 40 editors are kept by merging oldest blocks, protecting in-flight streams; if too many streams are simultaneously active the cap may temporarily be exceeded. The merged editor is recreated when its constituents change. The transcript follows updates while sticky: scrolling within 8 pixels of the bottom enables following, and updates also follow when within 200 pixels before rendering. Each deferred follow frame stops chasing if the raw distance exceeds 200 pixels. Scrolling further up pauses following; returning to the bottom resumes it. Rebuilding the transcript resets following and scrolls to the bottom. Show thinking toggles captured thinking editors. Thinking is capped at 1 KB per message, tool results at 2 KB, and tool arguments at 120 characters.

## Stage 3

Extension select, confirm, input and editor requests appear in a queued in-tab dialog with Cancel; closing the tab cancels pending requests. Tool blocks show name, arguments (up to 120 characters), status and up to 2 KB of result. Bash updates are associated heuristically with the most recently started running bash tool. Show thinking is off by default; enabling it displays up to 1 KB per message. Export saves session history as Markdown; in desktop tests only, `DESKTOP_TEST=1` and `PI_FAKE_EXPORT_FILE` bypass the save dialog and write to that path. Image attachments are unsupported; image content is represented by `[image]`.

Smoke test: request an extension dialog and answer or cancel it; run a tool and inspect its status, toggle Show thinking during a run, and export a session to Markdown.

`PI_COMMAND` overrides the executable for testing. The deterministic `tests/pi-fake.cjs` accepts REJECT:, CRASH:, HANG:, SLOW:, UI:, RETRY:, COMPACT:, TOOLS:, and BASH: prompt prefixes.

Real-harness discovery and launch are covered by this manual smoke test, not the credential-free automated suite: open a pi-gui tab, pick a repository, submit a prompt and observe the response; check model and thinking selection, statistics, and Stop, Steer, Follow-up, and Clear queue during a longer run. Open a second tab and check independent conversations, change a tab directory, and close a tab during a run.

For a Stage-2 smoke test, name a session, send a prompt, clone and fork it, start a new session and resume the named session. Open Commands� and run a discovered command; verify `/settings` reports that TUI commands are unavailable.
