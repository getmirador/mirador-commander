# Commander for Mirador

A Total Commander-inspired dual-pane file manager plugin for [Mirador](https://getmirador.app), available both as a **workspace tab** beside the chat and as a **standalone window** from the command palette (`Ctrl+K` / `Cmd+K` → Open Commander).

## Features

- **Dual-pane navigation & selection**: Independent left/right panes with draggable splitter, multiple folder tabs per pane (`Ctrl+T` / `Ctrl+W`), back/forward history (`Alt+Left` / `Alt+Right`), clickable breadcrumbs, editable path bar (`Ctrl+L`), quick filter (`/` or `Ctrl+S`), hidden files toggle (`Ctrl+H`), sortable columns (`Name`, `Ext`, `Size`, `Date`) you resize by dragging the edges of their headers (double-click an edge to reset them), `Tab` pane switching, `Space`/`Insert` marking (with recursive folder size calculation on `Space`), calculate all folder sizes in the active pane via the **Sizes** toolbar button or `Alt+Shift+Enter` (`Esc` to cancel, with size-aware sorting), pattern select/unselect (`+` / `-` / `*`), and drag-and-drop copy/move.
- **File operations (`F5`–`F8`)**: Copy (`F5`), Move (`F6`), Rename (`F2` / `Shift+F6`), New folder (`F7`), New file (`Shift+F4`), Move to Trash (`F8` with one-click **Undo**), Permanent delete (`Shift+F8`), conflict resolution (`Overwrite`, which puts what it replaces in the Trash, except files replaced when a copied folder merges into one of the same name, `Skip`, `Auto-rename`), and Properties + `chmod` (`Alt+Enter`).
- **Built-in Viewer (`F3`) & Editor (`F4`)**: View text/code with line numbers, pretty-print minified JSON with Format, rendered Markdown toggle, images, and paged binary Hex dump; edit UTF-8 files inline with `Ctrl/Cmd+S` (and external modification guard) or open in your external editor.
- **Pane & directory tools**: Swap panes (`Ctrl+U`), mirror active folder to opposite pane (`Alt+=` or `Ctrl+.`), Compare Directories (`Shift+F2` marks unique/newer files in both panes), Directory Hotlist / bookmarks (`Ctrl+D`), and quick jump to Home, Root, or any open Mirador workspace.
- **Recursive Search (`Alt+F7`)**: Search by filename glob/regex and file content with line previews, double-click jump, and **Feed to listbox** virtual tabs.
- **Multi-Rename Tool (`Ctrl+M`)**: Total Commander masks (`[N]`, `[N1-5]`, `[E]`, `[C]`, `[P]`, `[Y]-[M]-[D]`), search & replace (plain/regex), case transforms, live preview with collision detection, cycle-safe rename, and Undo.
- **Archives**: Enter `.zip`, `.tar`, `.tar.gz`/`.tgz`, `.tar.bz2`, and `.tar.xz` archives as virtual folders, preview files inside with `F3`, extract selected items with `F5`, pack selected files (`Alt+F5`), and unpack archives (`Alt+F9`).
- **Mirador chat & agent integration**: Drop selected paths into the composer (**To composer**), send a prompt or start a conversation about selected files (**Ask agent**), and let agents inspect your selection (`commander_state`) or open folders (`commander_open`) via on-demand MCP tools.

## Development

```bash
bun install
bun run build       # bundles view/main.tsx -> dist/view.js
bun run typecheck   # tsc --noEmit
bun run test        # unit tests
scripts/e2e.sh      # Playwright e2e against a Mirador test host
```

Symlink into Mirador's plugins directory for local development:

```bash
ln -sfn /Users/perdos/prj/mirador-commander ~/.mirador/plugins/commander
```

Then restart Mirador (`⌘⇧R`) to load the plugin.
