# Implementation task: pi-gui desktop session view

## Business case

Users need to work with the locally installed Pi coding harness without leaving the application. A dedicated **pi-gui** view should let them submit prompts and read responses while keeping multiple independent conversations in separate tabs. Selecting a working directory gives each session an explicit project context for Pi's tools and project instructions.

## Scope and user experience

- Desktop application only. Browser mode must not attempt to launch Pi or expose desktop-only controls as functional.
- Offer **pi-gui** as a separate view that users can open in a tab. Each pi-gui tab manages one independent Pi session.
- The initial view contains two Monaco editors: a read-only conversation/output editor and an editable prompt editor. Provide a Send control to submit the prompt to that tab's session.
- Display submitted prompts and Pi responses in the output editor. Show meaningful progress and errors, including launch, configuration, and provider failures; never silently lose a prompt.
- Provide a folder picker and display the selected working directory. Launch Pi with that directory as its working directory.
- Changing the working directory starts a **new session** for that tab rather than moving the existing conversation. Make the reset clear to the user and handle cancellation without changing the existing session.
- Closing a tab must clean up its session and associated resources. Sessions in other tabs must remain unaffected.
- Use the installed Pi harness and its configured model and credentials. Do not embed credentials in the renderer.

## Acceptance criteria

1. A desktop user can create a pi-gui tab, select a directory, enter a prompt, send it, and see the resulting conversation in the read-only editor.
2. Two pi-gui tabs maintain independent working directories, prompts, output, and session lifecycles.
3. A cancelled folder selection leaves the current session unchanged. A confirmed directory change starts a fresh session and clearly replaces the displayed conversation.
4. Empty prompts are not submitted. Prevent accidental concurrent submissions or explicitly define their behavior; the interface must not misrepresent a prompt as completed while Pi is still working.
5. Missing Pi, startup failure, unexpected exit, and prompt/provider errors are visible and do not crash the application. Closing a tab or window cleans up its process even during a run.
6. Existing file tabs, editor groups, toolbar actions, browser mode, and desktop security boundaries continue to work.

## Implementation considerations

- Use a secure, narrowly scoped Electron IPC/preload bridge; retain context isolation, sandboxing, and disabled renderer Node integration. Validate requests and associate sessions with the owning window/tab.
- Pi supports a long-lived JSONL RPC process (`pi --mode rpc`); consult the installed harness documentation, including `docs/cli-integration.md`, `docs/rpc.md`, and the relevant RPC event and extension-UI references. Handle Windows executable discovery, process startup, streaming, framing, errors, shutdown, and extension UI requests appropriately. An SDK integration is an alternative if packaging and lifecycle are handled safely.
- Decide and document session persistence and how unsupported interactive Pi extension requests are surfaced. Do not imply support for interactions that the view cannot handle.
- The folder picker must be a native desktop dialog. Avoid constructing shell commands from user-selected paths or prompts.

## Verification

- Follow `AGENTS.md`: strict TypeScript without `any`; add Playwright feature tests in the prescribed structure, covering behavior and relevant edge cases. Shared features must run in both browser and hidden desktop modes; desktop-only behavior should be tested in desktop mode and browser unavailability verified separately.
- Use a controlled fake Pi process or equivalent deterministic test seam to test session isolation, streamed output, errors, folder changes, and cleanup without live credentials or network access. Also document any manual smoke test against the installed harness.
- Run `npm run check` and `npm test` from `monaco/`, report coverage and any failures, and run `npm run build:desktop` to refresh the portable executable.

## Known baseline

The prior test run had three desktop layout-test failures. The most recent portable rebuild failed because `monaco/release/win-unpacked` was locked; the existing portable executable may be stale. Recheck and report current results rather than assuming these issues remain unchanged.
