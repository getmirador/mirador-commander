# Commander for Mirador

A Total Commander-style dual-pane file manager plugin for Mirador (plugin API 14: workspace tab, standalone window, background workspace listing, and on-demand MCP tools).

- Bun and TypeScript strict everywhere; imports carry `.ts` / `.tsx` extensions. React 19 for `view/`, bundled into `dist/view.js` by `scripts/build-view.ts`.
- Run `bun run typecheck`, `bun run test` (not bare `bun test`, which would pick up Playwright specs), `bun run build`, and `scripts/e2e.sh` before every commit.
- `mirador/api.ts` holds the Mirador plugin API interfaces (`shared/canvas-plugins.ts` and view bridge).
- Mirador's sandboxed iframe has no `allow-forms`: never rely on `<form onSubmit>`; handle clicks and `Enter`/`Escape` explicitly.
- `commander/` holds the pure host-side modules (`fs-ops.ts`, `archives.ts`, `preview.ts`, `search.ts`, `multi-rename.ts`, `compare.ts`, `pattern.ts`, `controller.ts`); `host.ts` wires `workspaceTab`, `window`, `background`, and MCP tools; `view/` renders the UI using Mirador's `--mirador-*` CSS custom properties.
- Default delete (`F8`) moves items to the OS Trash (`~/.Trash` on macOS, XDG Trash on Linux, overridable with `COMMANDER_TRASH_DIR` for tests) and returns an Undo action.
- Multi-rename uses a cycle-safe two-phase temp rename so swaps and case-only renames on case-insensitive filesystems work cleanly.
- Commits: authored by the owner only, with no AI attribution or trailers. One plain sentence saying what the user gets.
- Releases: bump `version` in `plugin.json` and tag the commit `v<version>`.
