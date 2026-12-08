# Test organization

Tests are organized by dependency stage, feature, and, where atomic design applies, composition level:

- `Stage_0` contains foundational tests with no other feature prerequisites.
- `Stage_1`, `Stage_2`, and later stages contain tests that depend on additional features.
- `Feature_<name>` groups tests for the same functionality within a stage. A feature can appear in multiple stages as its dependencies grow.
- `Atom_`, `Molecule_`, and `Organism_` identify composition levels where atomic design applies.

Shared test infrastructure and tools do not count as feature dependencies. Each feature spec starts with a comment describing the functionality it covers. File tabs are currently a foundational feature; composition-level directories are omitted because atomic design does not apply to these tests.

From `monaco/`, run `npm test` to execute every feature spec in headless Chromium and again in a hidden Electron window. Tests must import `test` and `expect` from the shared `tests/fixtures.ts`, which supplies the correct page in both modes. Electron tests redirect downloads to a temporary directory and forcibly close test windows during cleanup; normal application behavior is unchanged. Install the browser once with `npx playwright install chromium` if needed. Each mode prints coverage and writes reports to `coverage/browser/` and `coverage/desktop/`. Coverage measures renderer TypeScript, not Electron's main process, Monaco, or the test code.

Stage_2/Feature_PiGui covers desktop pi-gui availability and browser absence. `tests/pi-fake.cjs` is a deterministic offline Pi RPC process for desktop tests.
