# Project instructions

- Implement application and test code in TypeScript with strict typing; do not use `any`.
- For every requested feature, add Playwright tests for its behavior and relevant edge cases. Every shared feature test must run in both headless browser mode and hidden desktop application mode. Review existing tests retroactively when changing a feature, and add missing regression tests. Do not claim exhaustive coverage when cases remain untested.
- Organize tests under `monaco/tests/Stage_<n>/Feature_<name>/`, with `Atom_`, `Molecule_`, or `Organism_` levels when atomic design applies. Each feature spec starts with a comment explaining the functionality.
- Run `npm run check` and `npm test` from `monaco/` for code changes. Tests must report coverage. After each change, rebuild the Windows desktop application with `npm run build:desktop` so the portable executable is current.
