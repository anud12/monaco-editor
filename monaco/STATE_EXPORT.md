# Exported editor state

Use **Export state** to download `editor-state.json`. The JSON is compact and validated against `src/state.schema.json` before download. It is diagnostic only; it cannot restore file contents or reopen files.

The export contains filenames, tab order, active/focused groups, modified and preview flags, split directions and proportions, and viewport dimensions. It does **not** contain file contents or full file paths. Filenames can still be sensitive; review the export before sharing it.

Format version 2 uses short keys to reduce size:

- `v`: format version; `m`: `web` or `desktop`; `b`: UTC build timestamp (development server start time in web development mode); `w`: viewport width and height; `l`: layout tree.
- A group has `t` (tabs as `[filename, flags]`), `a` (active tab index, or -1), and `f` (focused).
- Tab flags use bit 0 for modified and bit 1 for preview.
- A split has `d` (`r` for side-by-side, `c` for stacked), `p` (first child's size as a rounded percentage), and `c` (the two child nodes).
