import { useEffect, useRef } from "react";
import type { DirectoryListing, DirSizeResult, FileEntry, PaneId, PaneState, PaneTabState } from "../commander/model.ts";
import { hasParentRow } from "./Pane.tsx";

export interface KeyboardContext {
  disabled: boolean;
  panes: Record<PaneId, PaneState> | null;
  activePane: PaneId;
  activeTab: PaneTabState | null;
  entries: FileEntry[];
  listing: DirectoryListing | null;
  cursorIndex: number;
  cursorEntry: FileEntry | null;
  quickSearch: { paneId: PaneId; query: string } | null;
  dirSizes: Record<string, DirSizeResult>;
  calculatingActivePane: boolean;
  activatePane(paneId: PaneId): void;
  setCursor(paneId: PaneId, nextIdx: number): void;
  toggleSelectRow(paneId: PaneId, path: string, rowIndex: number, range?: boolean): void;
  selectAll(paneId: PaneId): void;
  invertSelection(paneId: PaneId): void;
  setQuickSearch(next: { paneId: PaneId; query: string } | null): void;
  applyQuickSearch(paneId: PaneId, query: string, step: -1 | 0 | 1): void;
  goUp(paneId: PaneId): void;
  goBack(paneId: PaneId): void;
  goForward(paneId: PaneId): void;
  openEntry(paneId: PaneId, entry: FileEntry): void;
  openInOppositePane(entry: FileEntry): void;
  measureDirSize(path: string): void;
  calculateAllDirSizes(): void;
  cancelDirSizes(): void;
  openProperties(path: string): void;
  openHelp(): void;
  triggerCompare(): void;
  openRename(entry: FileEntry): void;
  openViewer(path: string, mode: "view" | "edit"): void;
  openMkfile(parentDir: string): void;
  openMkdir(parentDir: string): void;
  triggerCopyOrMove(op: "copy" | "move"): void;
  triggerDelete(permanent: boolean): void;
  triggerPack(): void;
  triggerUnpack(): void;
  openSearch(rootPath: string): void;
  openSelectPattern(mode: "select" | "unselect"): void;
  openFilter(paneId: PaneId): void;
  mirrorPane(): void;
  swapPanes(): void;
  triggerMultiRename(): void;
  openHotlist(): void;
  toggleHidden(): void;
  toggleQuickView(): void;
  refreshBoth(): void;
  editPath(paneId: PaneId): void;
  newTab(paneId: PaneId): void;
  closeActiveTab(paneId: PaneId): void;
  cycleTab(paneId: PaneId, delta: -1 | 1): void;
  copySelectedPaths(): void;
  openAsWorkspace(): void;
}

const oppositeOf = (paneId: PaneId): PaneId => (paneId === "left" ? "right" : "left");

/**
 * Registers one stable `window` keydown listener (via ref) so cursor/selection changes never detach and
 * re-attach the listener.
 */
export function useCommanderKeyboard(ctx: KeyboardContext) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const c = ctxRef.current;
      if (c.disabled || !c.panes || !c.activeTab) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;

      const { activePane, activeTab: tab, entries, listing, cursorIndex: currentIdx, cursorEntry: currentEntry, quickSearch } = c;
      const showParent = hasParentRow(listing, tab);
      const totalRows = entries.length + (showParent ? 1 : 0);
      const mod = e.ctrlKey || e.metaKey;

      // Active Quick Search (type-to-jump) intercepts Escape, Backspace, ↑/↓ cycling, Enter, and printable chars.
      if (quickSearch && quickSearch.paneId === activePane) {
        if (e.key === "Escape") {
          e.preventDefault();
          c.setQuickSearch(null);
          return;
        }
        if (e.key === "Backspace" && !mod && !e.altKey) {
          e.preventDefault();
          const trimmed = quickSearch.query.slice(0, -1);
          if (!trimmed) c.setQuickSearch(null);
          else c.applyQuickSearch(activePane, trimmed, 0);
          return;
        }
        if (e.key === "ArrowDown" && !mod && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          c.applyQuickSearch(activePane, quickSearch.query, 1);
          return;
        }
        if (e.key === "ArrowUp" && !mod && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          c.applyQuickSearch(activePane, quickSearch.query, -1);
          return;
        }
        if (e.key === "Enter" && !e.altKey && !mod) {
          e.preventDefault();
          c.setQuickSearch(null);
          if (showParent && currentIdx === 0) c.goUp(activePane);
          else if (currentEntry) c.openEntry(activePane, currentEntry);
          return;
        }
        if (e.key.length === 1 && !mod && !e.altKey) {
          e.preventDefault();
          c.applyQuickSearch(activePane, quickSearch.query + e.key, 0);
          return;
        }
      }

      if (e.key === "Escape" && c.calculatingActivePane) {
        e.preventDefault();
        c.cancelDirSizes();
        return;
      }
      if (e.key === "Tab" && mod) {
        e.preventDefault();
        c.cycleTab(activePane, e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        c.activatePane(oppositeOf(activePane));
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const nextIdx = Math.min(Math.max(0, totalRows - 1), currentIdx + 1);
        if (e.shiftKey && currentEntry) c.toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
        c.setCursor(activePane, nextIdx);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        const nextIdx = Math.max(0, currentIdx - 1);
        if (e.shiftKey && currentEntry) c.toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
        c.setCursor(activePane, nextIdx);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        c.setCursor(activePane, 0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        c.setCursor(activePane, Math.max(0, totalRows - 1));
        return;
      }
      if (e.key === "PageDown") {
        e.preventDefault();
        c.setCursor(activePane, Math.min(Math.max(0, totalRows - 1), currentIdx + 15));
        return;
      }
      if (e.key === "PageUp") {
        e.preventDefault();
        c.setCursor(activePane, Math.max(0, currentIdx - 15));
        return;
      }
      if (e.key === "Enter" && e.altKey && e.shiftKey && !mod) {
        e.preventDefault();
        c.calculateAllDirSizes();
        return;
      }
      if (e.key === "Enter" && e.altKey && !e.shiftKey && !mod) {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) c.openProperties(currentEntry.path);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (showParent && currentIdx === 0) c.goUp(activePane);
        else if (currentEntry) c.openEntry(activePane, currentEntry);
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        c.goUp(activePane);
        return;
      }
      if (e.key === " " || e.key === "Insert") {
        e.preventDefault();
        if (currentEntry) {
          c.toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
          if (e.key === " " && currentEntry.isDir && c.dirSizes[currentEntry.path] === undefined) {
            c.measureDirSize(currentEntry.path);
          }
          c.setCursor(activePane, Math.min(Math.max(0, totalRows - 1), currentIdx + 1));
        }
        return;
      }
      if (e.key === "ArrowLeft" && e.altKey) {
        e.preventDefault();
        c.goBack(activePane);
        return;
      }
      if (e.key === "ArrowRight" && e.altKey) {
        e.preventDefault();
        c.goForward(activePane);
        return;
      }
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && mod) {
        e.preventDefault();
        if (currentEntry && (currentEntry.isDir || currentEntry.isArchive)) {
          c.openInOppositePane(currentEntry);
        }
        return;
      }

      // Function keys (classic Total Commander)
      if (e.key === "F1" || e.key === "?") {
        e.preventDefault();
        c.openHelp();
        return;
      }
      if (e.key === "F2" && e.shiftKey) {
        e.preventDefault();
        c.triggerCompare();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) c.openRename(currentEntry);
        return;
      }
      if (e.key === "F3") {
        e.preventDefault();
        if (currentEntry && !currentEntry.isDir) c.openViewer(currentEntry.path, "view");
        return;
      }
      if (e.key === "F4" && e.shiftKey) {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) c.openMkfile(tab.path);
        return;
      }
      if (e.key === "F4") {
        e.preventDefault();
        if (currentEntry && !currentEntry.isDir && !currentEntry.path.includes("::")) {
          c.openViewer(currentEntry.path, "edit");
        }
        return;
      }
      if (e.key === "F5" && e.altKey) {
        e.preventDefault();
        c.triggerPack();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        c.triggerCopyOrMove("copy");
        return;
      }
      if (e.key === "F6" && e.shiftKey) {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) c.openRename(currentEntry);
        return;
      }
      if (e.key === "F6") {
        e.preventDefault();
        c.triggerCopyOrMove("move");
        return;
      }
      if (e.key === "F7" && e.altKey) {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) c.openSearch(tab.path);
        return;
      }
      if (e.key === "F7") {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) c.openMkdir(tab.path);
        return;
      }
      if (e.key === "F8" || e.key === "Delete") {
        e.preventDefault();
        c.triggerDelete(e.shiftKey);
        return;
      }
      if (e.key === "F9" && e.altKey) {
        e.preventDefault();
        c.triggerUnpack();
        return;
      }

      // Pattern selection (+, -, *)
      if (e.key === "+" && !mod) {
        e.preventDefault();
        c.openSelectPattern("select");
        return;
      }
      if (e.key === "-" && !mod) {
        e.preventDefault();
        c.openSelectPattern("unselect");
        return;
      }
      if (e.key === "*" && !mod) {
        e.preventDefault();
        c.invertSelection(activePane);
        return;
      }
      if (e.key === "/" && !mod) {
        e.preventDefault();
        c.openFilter(activePane);
        return;
      }
      if (e.altKey && e.key === "=") {
        e.preventDefault();
        c.mirrorPane();
        return;
      }

      // Ctrl/Cmd shortcuts
      if (mod) {
        const lower = e.key.toLowerCase();
        if (lower === "c" && e.shiftKey) {
          e.preventDefault();
          c.copySelectedPaths();
        } else if (lower === "o" && e.shiftKey) {
          e.preventDefault();
          c.openAsWorkspace();
        } else if (lower === "a") {
          e.preventDefault();
          c.selectAll(activePane);
        } else if (lower === "u") {
          e.preventDefault();
          c.swapPanes();
        } else if (lower === "m") {
          e.preventDefault();
          c.triggerMultiRename();
        } else if (lower === "d") {
          e.preventDefault();
          c.openHotlist();
        } else if (lower === "h") {
          e.preventDefault();
          c.toggleHidden();
        } else if (lower === "q") {
          e.preventDefault();
          c.toggleQuickView();
        } else if (lower === "r") {
          e.preventDefault();
          c.refreshBoth();
        } else if (lower === "l") {
          e.preventDefault();
          c.editPath(activePane);
        } else if (lower === "s") {
          e.preventDefault();
          c.openFilter(activePane);
        } else if (lower === "t") {
          e.preventDefault();
          c.newTab(activePane);
        } else if (lower === "w") {
          e.preventDefault();
          c.closeActiveTab(activePane);
        } else if (e.key === ".") {
          e.preventDefault();
          c.mirrorPane();
        }
        return;
      }

      // Start Quick Search (type-to-jump) when typing any regular character directly in the file list.
      if (!mod && !e.altKey && e.key.length === 1 && ![" ", "+", "-", "*", "/", "?"].includes(e.key)) {
        e.preventDefault();
        c.applyQuickSearch(activePane, e.key, 0);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
