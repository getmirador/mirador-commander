import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  ArchiveFormat,
  CommanderHostState,
  CompareDirsResult,
  ConflictItem,
  ConflictPolicy,
  DeleteResult,
  DirectoryListing,
  FileEntry,
  MultiRenameApplyResult,
  PaneId,
  PaneState,
  PaneTabState,
  SearchFeed,
  SortField,
  TransferResult,
  UndoAction,
} from "../commander/model.ts";
import { matchesPattern } from "../commander/pattern.ts";
import { resolveQuickSearch } from "../commander/quick-search.ts";
import { basenameOf, failureText, parentOf, sendAction } from "./bridge.ts";
import {
  AskAgentDialog,
  ConflictDialog,
  DeleteConfirmDialog,
  HelpDialog,
  HotlistDialog,
  PackDialog,
  PropertiesDialog,
  TextPromptDialog,
} from "./Dialogs.tsx";
import {
  ChatIcon,
  CompareIcon,
  EyeIcon,
  HomeIcon,
  RefreshIcon,
  SearchIcon,
  StarIcon,
  SwapIcon,
} from "./icons.tsx";
import { MultiRenameModal } from "./MultiRenameModal.tsx";
import { hasParentRow, PaneView, visibleEntriesOf } from "./Pane.tsx";
import { SearchModal } from "./SearchModal.tsx";
import { ViewerEditorModal } from "./ViewerEditorModal.tsx";
import viewStyles from "./view.css" with { type: "text" };

const TOAST_MS = 6000;

type ActiveDialog =
  | { kind: "viewer"; path: string; mode: "view" | "edit" }
  | { kind: "copy"; sources: string[]; destDir: string }
  | { kind: "move"; sources: string[]; destDir: string }
  | { kind: "conflict"; operation: "copy" | "move"; sources: string[]; destDir: string; conflicts: ConflictItem[] }
  | { kind: "mkdir"; parentDir: string }
  | { kind: "mkfile"; parentDir: string }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "delete"; paths: string[]; permanent: boolean }
  | { kind: "select-pattern"; mode: "select" | "unselect" }
  | { kind: "search"; rootPath: string }
  | { kind: "multi-rename"; paths: string[] }
  | { kind: "pack"; sources: string[]; destDir: string }
  | { kind: "unpack"; archivePath: string; destDir: string }
  | { kind: "hotlist" }
  | { kind: "properties"; path: string }
  | { kind: "ask-agent"; paths: string[] }
  | { kind: "help" };

interface ToastState {
  text: string;
  failed: boolean;
  undo?: UndoAction;
}

interface ContextMenuState {
  x: number;
  y: number;
  paneId: PaneId;
  entry: FileEntry | null;
}

function activeTabOf(pane: PaneState): PaneTabState {
  return pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0]!;
}

const oppositeOf = (paneId: PaneId): PaneId => (paneId === "left" ? "right" : "left");

function CommanderApp() {
  const [hostState, setHostState] = useState<CommanderHostState | null>(null);
  const [panes, setPanes] = useState<Record<PaneId, PaneState> | null>(null);
  const [activePane, setActivePane] = useState<PaneId>("left");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const lastRevisionRef = useRef<number>(0);
  const clientIdRef = useRef<string>(`view-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const [listings, setListings] = useState<Record<PaneId, DirectoryListing | null>>({ left: null, right: null });
  const [loadingPane, setLoadingPane] = useState<Record<PaneId, boolean>>({ left: false, right: false });
  const [selections, setSelections] = useState<Record<PaneId, Set<string>>>({ left: new Set(), right: new Set() });
  const [cursors, setCursors] = useState<Record<PaneId, number>>({ left: 0, right: 0 });
  const [dirSizes, setDirSizes] = useState<Record<string, number>>({});
  const [filters, setFilters] = useState<Record<PaneId, { open: boolean; text: string }>>({
    left: { open: false, text: "" },
    right: { open: false, text: "" },
  });
  const [editingPathPane, setEditingPathPane] = useState<PaneId | null>(null);
  const [quickSearch, setQuickSearch] = useState<{ paneId: PaneId; query: string } | null>(null);
  const [dialog, setDialog] = useState<ActiveDialog | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const shellRef = useRef<HTMLDivElement>(null);
  const focusShell = () => {
    shellRef.current?.focus({ preventScroll: true });
  };
  const panesContainerRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, failed = false, undo?: UndoAction) => {
    setToast({ text, failed, undo });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // Subscribe to Mirador host state.
  useEffect(() => {
    return window.mirador.onState((incoming) => {
      setHostState(incoming);
      const isInitial = lastRevisionRef.current === 0;
      const isExternalChange = incoming.revision !== lastRevisionRef.current && incoming.lastSavedBy !== clientIdRef.current;
      lastRevisionRef.current = incoming.revision;
      if (isInitial || isExternalChange) {
        setPanes(incoming.panes);
        setActivePane(incoming.activePane);
        setSplitRatio(incoming.prefs.splitRatio);
      }
    });
  }, []);

  // Persist pane layout to Mirador storage immediately (debounced only for continuous splitter drag).
  const persistLayout = useCallback((nextPanes: Record<PaneId, PaneState>, nextActive: PaneId, nextRatio?: number, debounceMs = 0) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const sendSave = () => {
      void sendAction({
        kind: "save-layout",
        panes: nextPanes,
        activePane: nextActive,
        clientId: clientIdRef.current,
        ...(nextRatio !== undefined && { prefs: { splitRatio: nextRatio } }),
      }).catch(() => {});
    };
    if (debounceMs > 0) saveTimerRef.current = setTimeout(sendSave, debounceMs);
    else sendSave();
  }, []);

  const activatePane = useCallback(
    (paneId: PaneId) => {
      if (activePane !== paneId) {
        setQuickSearch(null);
        setActivePane(paneId);
        if (panes) persistLayout(panes, paneId);
      }
      focusShell();
    },
    [activePane, panes, persistLayout],
  );

  const refreshPane = useCallback(async (paneId: PaneId, tab: PaneTabState) => {
    if (tab.virtualSearch) return;
    setLoadingPane((prev) => ({ ...prev, [paneId]: true }));
    try {
      const listing = await sendAction<DirectoryListing>({
        kind: "list",
        path: tab.path,
        showHidden: tab.showHidden,
        sortField: tab.sortField,
        sortDir: tab.sortDir,
      });
      setListings((prev) => ({ ...prev, [paneId]: listing }));
    } catch (err) {
      setListings((prev) => ({
        ...prev,
        [paneId]: { path: tab.path, parentPath: parentOf(tab.path), archive: null, entries: [], error: failureText(err) },
      }));
    } finally {
      setLoadingPane((prev) => ({ ...prev, [paneId]: false }));
    }
  }, []);

  const leftTab = panes ? activeTabOf(panes.left) : null;
  const rightTab = panes ? activeTabOf(panes.right) : null;

  useEffect(() => {
    if (leftTab) void refreshPane("left", leftTab);
  }, [leftTab?.path, leftTab?.showHidden, leftTab?.sortField, leftTab?.sortDir, leftTab?.virtualSearch]);

  useEffect(() => {
    if (rightTab) void refreshPane("right", rightTab);
  }, [rightTab?.path, rightTab?.showHidden, rightTab?.sortField, rightTab?.sortDir, rightTab?.virtualSearch]);

  const refreshBoth = useCallback(() => {
    if (leftTab) void refreshPane("left", leftTab);
    if (rightTab) void refreshPane("right", rightTab);
  }, [leftTab, rightTab, refreshPane]);

  const visibleLeft = useMemo(
    () => (leftTab ? visibleEntriesOf(listings.left, leftTab, filters.left.text) : []),
    [listings.left, leftTab, filters.left.text],
  );
  const visibleRight = useMemo(
    () => (rightTab ? visibleEntriesOf(listings.right, rightTab, filters.right.text) : []),
    [listings.right, rightTab, filters.right.text],
  );

  const visibleFor = (paneId: PaneId) => (paneId === "left" ? visibleLeft : visibleRight);
  const tabFor = (paneId: PaneId) => (paneId === "left" ? leftTab : rightTab);

  const cursorEntryOf = (paneId: PaneId): FileEntry | null => {
    const tab = tabFor(paneId);
    if (!tab) return null;
    const entries = visibleFor(paneId);
    const showParent = hasParentRow(listings[paneId], tab);
    const idx = cursors[paneId];
    if (showParent) {
      if (idx === 0) return null;
      return entries[idx - 1] ?? null;
    }
    return entries[idx] ?? null;
  };

  /** Returns explicitly marked paths in `paneId`, or falls back to the focused cursor item. */
  const targetPathsOf = (paneId: PaneId): string[] => {
    const marked = [...selections[paneId]];
    if (marked.length > 0) return marked;
    const entry = cursorEntryOf(paneId);
    return entry ? [entry.path] : [];
  };

  // Report current selection to host so `commander_state` MCP tool always has fresh data.
  useEffect(() => {
    if (!leftTab || !rightTab) return;
    const cursorEntry = cursorEntryOf(activePane);
    const timer = setTimeout(() => {
      void sendAction({
        kind: "record-selection",
        selection: {
          activePane,
          leftPath: leftTab.path,
          rightPath: rightTab.path,
          selectedPaths: [...selections[activePane]],
          cursorPath: cursorEntry?.path ?? null,
        },
      }).catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [activePane, leftTab?.path, rightTab?.path, selections, cursors, listings]);

  const updatePanes = useCallback(
    (updater: (prev: Record<PaneId, PaneState>) => Record<PaneId, PaneState>, nextActive?: PaneId) => {
      setPanes((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        persistLayout(next, nextActive ?? activePane);
        return next;
      });
      if (nextActive) setActivePane(nextActive);
    },
    [activePane, persistLayout],
  );

  const updateActiveTab = useCallback(
    (paneId: PaneId, updater: (tab: PaneTabState) => PaneTabState) => {
      updatePanes((prev) => {
        const pane = prev[paneId];
        const current = activeTabOf(pane);
        const updated = updater(current);
        return {
          ...prev,
          [paneId]: {
            ...pane,
            tabs: pane.tabs.map((t) => (t.id === current.id ? updated : t)),
          },
        };
      });
    },
    [updatePanes],
  );

  const navigatePane = useCallback(
    (paneId: PaneId, nextPath: string) => {
      setQuickSearch(null);
      setSelections((prev) => ({ ...prev, [paneId]: new Set() }));
      setCursors((prev) => ({ ...prev, [paneId]: 0 }));
      setFilters((prev) => ({ ...prev, [paneId]: { open: false, text: "" } }));
      updateActiveTab(paneId, (tab) => {
        const trimmedHistory = tab.history.slice(0, tab.historyIndex + 1);
        if (trimmedHistory[trimmedHistory.length - 1] !== nextPath) trimmedHistory.push(nextPath);
        return {
          ...tab,
          path: nextPath,
          title: basenameOf(nextPath),
          history: trimmedHistory,
          historyIndex: trimmedHistory.length - 1,
          virtualSearch: undefined,
        };
      });
    },
    [updateActiveTab],
  );

  const goBack = (paneId: PaneId) => {
    setQuickSearch(null);
    setSelections((prev) => ({ ...prev, [paneId]: new Set() }));
    setCursors((prev) => ({ ...prev, [paneId]: 0 }));
    updateActiveTab(paneId, (tab) => {
      if (tab.historyIndex <= 0) return tab;
      const nextIndex = tab.historyIndex - 1;
      const nextPath = tab.history[nextIndex]!;
      return { ...tab, path: nextPath, title: basenameOf(nextPath), historyIndex: nextIndex, virtualSearch: undefined };
    });
  };

  const goForward = (paneId: PaneId) => {
    setQuickSearch(null);
    setSelections((prev) => ({ ...prev, [paneId]: new Set() }));
    setCursors((prev) => ({ ...prev, [paneId]: 0 }));
    updateActiveTab(paneId, (tab) => {
      if (tab.historyIndex >= tab.history.length - 1) return tab;
      const nextIndex = tab.historyIndex + 1;
      const nextPath = tab.history[nextIndex]!;
      return { ...tab, path: nextPath, title: basenameOf(nextPath), historyIndex: nextIndex, virtualSearch: undefined };
    });
  };

  const goUp = (paneId: PaneId) => {
    const parent = listings[paneId]?.parentPath;
    if (parent) navigatePane(paneId, parent);
  };

  const newTab = (paneId: PaneId, customTab?: Partial<PaneTabState>) => {
    updatePanes((prev) => {
      const pane = prev[paneId];
      const base = activeTabOf(pane);
      const id = `${paneId}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const created: PaneTabState = {
        ...base,
        id,
        history: [customTab?.path ?? base.path],
        historyIndex: 0,
        virtualSearch: undefined,
        ...customTab,
      };
      return {
        ...prev,
        [paneId]: { tabs: [...pane.tabs, created], activeTabId: id },
      };
    });
  };

  const closeTab = (paneId: PaneId, tabId: string) => {
    updatePanes((prev) => {
      const pane = prev[paneId];
      if (pane.tabs.length <= 1) return prev;
      const idx = pane.tabs.findIndex((t) => t.id === tabId);
      const remaining = pane.tabs.filter((t) => t.id !== tabId);
      const nextActive = pane.activeTabId === tabId ? remaining[Math.max(0, idx - 1)]!.id : pane.activeTabId;
      return { ...prev, [paneId]: { tabs: remaining, activeTabId: nextActive } };
    });
  };

  const selectTab = (paneId: PaneId, tabId: string) => {
    setQuickSearch(null);
    setSelections((prev) => ({ ...prev, [paneId]: new Set() }));
    setCursors((prev) => ({ ...prev, [paneId]: 0 }));
    updatePanes((prev) => ({ ...prev, [paneId]: { ...prev[paneId], activeTabId: tabId } }));
  };

  const toggleSort = (paneId: PaneId, field: SortField) => {
    updateActiveTab(paneId, (tab) => ({
      ...tab,
      sortField: field,
      sortDir: tab.sortField === field && tab.sortDir === "asc" ? "desc" : "asc",
    }));
  };

  const swapPanes = () => {
    updatePanes((prev) => ({ left: prev.right, right: prev.left }));
    setListings((prev) => ({ left: prev.right, right: prev.left }));
    setSelections((prev) => ({ left: prev.right, right: prev.left }));
    setCursors((prev) => ({ left: prev.right, right: prev.left }));
    showToast("Swapped left and right panes");
  };

  const mirrorPane = () => {
    const srcTab = tabFor(activePane);
    if (!srcTab || srcTab.virtualSearch) return;
    navigatePane(oppositeOf(activePane), srcTab.path);
  };

  const toggleHidden = () => {
    updateActiveTab(activePane, (tab) => ({ ...tab, showHidden: !tab.showHidden }));
  };

  const openEntry = (paneId: PaneId, entry: FileEntry) => {
    if (entry.isDir) {
      navigatePane(paneId, entry.path);
    } else if (entry.isArchive) {
      navigatePane(paneId, `${entry.path}::`);
    } else {
      setDialog({ kind: "viewer", path: entry.path, mode: "view" });
    }
  };

  const toggleSelectRow = (paneId: PaneId, path: string, rowIndex: number, range = false) => {
    const tab = tabFor(paneId);
    if (!tab) return;
    const entries = visibleFor(paneId);
    const offset = hasParentRow(listings[paneId], tab) ? 1 : 0;

    setSelections((prev) => {
      const next = new Set(prev[paneId]);
      if (range) {
        const start = Math.min(cursors[paneId], rowIndex);
        const end = Math.max(cursors[paneId], rowIndex);
        for (let r = start; r <= end; r++) {
          const item = entries[r - offset];
          if (item) next.add(item.path);
        }
      } else if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return { ...prev, [paneId]: next };
    });
  };

  // File operation handlers.
  const executeTransfer = async (operation: "copy" | "move", sources: string[], destDir: string, policy: ConflictPolicy) => {
    try {
      const result = await sendAction<TransferResult>({ kind: operation, sources, destDir, policy });
      if (result.conflicts.length > 0) {
        setDialog({ kind: "conflict", operation, sources, destDir, conflicts: result.conflicts });
        return;
      }
      setDialog(null);
      setSelections((prev) => ({ ...prev, [activePane]: new Set() }));
      refreshBoth();
      const verb = operation === "copy" ? "Copied" : "Moved";
      const skipText = result.skipped > 0 ? ` (${result.skipped} skipped)` : "";
      showToast(`${verb} ${result.done} item${result.done === 1 ? "" : "s"}${skipText}`);
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const triggerCopyOrMove = (operation: "copy" | "move") => {
    const sources = targetPathsOf(activePane);
    const otherTab = tabFor(oppositeOf(activePane));
    if (sources.length === 0) {
      showToast(`Select a file or folder to ${operation}.`, true);
      return;
    }
    const destDir = otherTab && !otherTab.virtualSearch && !otherTab.path.includes("::") ? otherTab.path : (tabFor(activePane)?.path ?? "");
    setDialog({ kind: operation, sources, destDir });
  };

  const triggerDelete = (permanent: boolean) => {
    const paths = targetPathsOf(activePane);
    if (paths.length === 0) {
      showToast("Select a file or folder to delete.", true);
      return;
    }
    setDialog({ kind: "delete", paths, permanent });
  };

  const executeDelete = async (paths: string[], permanent: boolean) => {
    try {
      const res = await sendAction<DeleteResult>({ kind: "delete", paths, permanent });
      setDialog(null);
      setSelections((prev) => ({ ...prev, [activePane]: new Set() }));
      refreshBoth();
      const undo: UndoAction | undefined =
        !res.permanent && res.trashed.length > 0 ? { kind: "restore-trash", items: res.trashed } : undefined;
      showToast(
        res.permanent
          ? `Permanently deleted ${res.deleted} item${res.deleted === 1 ? "" : "s"}`
          : `Moved ${res.deleted} item${res.deleted === 1 ? "" : "s"} to Trash`,
        false,
        undo,
      );
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const executeUndo = async (undo: UndoAction) => {
    try {
      await sendAction({ kind: "undo", undo });
      setToast(null);
      refreshBoth();
      showToast(undo.kind === "restore-trash" ? "Restored from Trash" : "Reverted rename");
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const triggerCompare = async () => {
    if (!leftTab || !rightTab || leftTab.virtualSearch || rightTab.virtualSearch) {
      showToast("Open two folders to compare directories.", true);
      return;
    }
    try {
      const res = await sendAction<CompareDirsResult>({
        kind: "compare-dirs",
        leftPath: leftTab.path,
        rightPath: rightTab.path,
        showHidden: leftTab.showHidden || rightTab.showHidden,
      });
      setSelections({ left: new Set(res.leftMark), right: new Set(res.rightMark) });
      showToast(res.summary);
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const triggerPack = () => {
    const sources = targetPathsOf(activePane);
    if (sources.length === 0) {
      showToast("Select files or folders to pack.", true);
      return;
    }
    const otherTab = tabFor(oppositeOf(activePane));
    const destDir = otherTab && !otherTab.virtualSearch && !otherTab.path.includes("::") ? otherTab.path : (tabFor(activePane)?.path ?? "");
    setDialog({ kind: "pack", sources, destDir });
  };

  const triggerUnpack = () => {
    const entry = cursorEntryOf(activePane);
    if (!entry || !entry.isArchive) {
      showToast("Move cursor onto a .zip or .tar archive to unpack.", true);
      return;
    }
    const otherTab = tabFor(oppositeOf(activePane));
    const destDir = otherTab && !otherTab.virtualSearch && !otherTab.path.includes("::") ? otherTab.path : parentOf(entry.path) ?? "";
    setDialog({ kind: "unpack", archivePath: entry.path, destDir });
  };

  const triggerMultiRename = () => {
    const paths = targetPathsOf(activePane).filter((p) => !p.includes("::"));
    if (paths.length === 0) {
      showToast("Select one or more filesystem items for Multi-Rename.", true);
      return;
    }
    setDialog({ kind: "multi-rename", paths });
  };

  const addSelectedToComposer = async () => {
    const paths = targetPathsOf(activePane);
    if (paths.length === 0) {
      showToast("Select a file or folder first.", true);
      return;
    }
    try {
      await window.mirador.addToComposer(paths.join("\n"));
      showToast(`Added ${paths.length} path${paths.length === 1 ? "" : "s"} to composer`);
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const openAskAgent = () => {
    const paths = targetPathsOf(activePane);
    if (paths.length === 0) {
      showToast("Select a file or folder first.", true);
      return;
    }
    setDialog({ kind: "ask-agent", paths });
  };

  // Drag vertical splitter.
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: MouseEvent) => {
      const rect = panesContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = Math.min(0.8, Math.max(0.2, (e.clientX - rect.left) / rect.width));
      setSplitRatio(ratio);
    };
    const onUp = () => {
      setDraggingSplit(false);
      if (panes) persistLayout(panes, activePane, splitRatio, 100);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingSplit, panes, activePane, splitRatio, persistLayout]);

  // Dismiss context menu on click outside.
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    window.addEventListener("click", dismiss);
    return () => window.removeEventListener("click", dismiss);
  }, [contextMenu]);

  const applyQuickSearch = useCallback(
    (paneId: PaneId, nextQuery: string, step: -1 | 0 | 1 = 0) => {
      const tab = paneId === "left" ? leftTab : rightTab;
      if (!tab) return;
      const entries = paneId === "left" ? visibleLeft : visibleRight;
      const offset = hasParentRow(listings[paneId], tab) ? 1 : 0;
      const currentEntryIdx = Math.max(0, cursors[paneId] - offset);
      const match = resolveQuickSearch(entries, nextQuery, currentEntryIdx, step);
      setQuickSearch({ paneId, query: nextQuery });
      if (match) {
        setCursors((prev) => ({ ...prev, [paneId]: match.entryIndex + offset }));
      }
    },
    [leftTab, rightTab, visibleLeft, visibleRight, listings, cursors],
  );

  const quickSearchDisplayFor = (paneId: PaneId) => {
    if (!quickSearch || quickSearch.paneId !== paneId) return null;
    const tab = tabFor(paneId);
    if (!tab) return null;
    const entries = visibleFor(paneId);
    const offset = hasParentRow(listings[paneId], tab) ? 1 : 0;
    const currentEntryIdx = Math.max(0, cursors[paneId] - offset);
    const match = resolveQuickSearch(entries, quickSearch.query, currentEntryIdx, 0);
    return {
      query: quickSearch.query,
      matchCount: match?.matches.length ?? 0,
      matchOrdinal: match?.matchOrdinal ?? 0,
    };
  };

  // Global Total Commander keyboard handler.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (dialog || editingPathPane) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (!panes) return;

      const tab = tabFor(activePane);
      if (!tab) return;
      const entries = visibleFor(activePane);
      const showParent = hasParentRow(listings[activePane], tab);
      const totalRows = entries.length + (showParent ? 1 : 0);
      const currentIdx = cursors[activePane];
      const currentEntry = cursorEntryOf(activePane);
      const mod = e.ctrlKey || e.metaKey;

      // Active Quick Search (type-to-jump) intercepts Escape, Backspace, ↑/↓ cycling, Enter, and printable chars.
      if (quickSearch && quickSearch.paneId === activePane) {
        if (e.key === "Escape") {
          e.preventDefault();
          setQuickSearch(null);
          return;
        }
        if (e.key === "Backspace" && !mod && !e.altKey) {
          e.preventDefault();
          const trimmed = quickSearch.query.slice(0, -1);
          if (!trimmed) setQuickSearch(null);
          else applyQuickSearch(activePane, trimmed, 0);
          return;
        }
        if (e.key === "ArrowDown" && !mod && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          applyQuickSearch(activePane, quickSearch.query, 1);
          return;
        }
        if (e.key === "ArrowUp" && !mod && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          applyQuickSearch(activePane, quickSearch.query, -1);
          return;
        }
        if (e.key === "Enter" && !e.altKey && !mod) {
          e.preventDefault();
          setQuickSearch(null);
          if (showParent && currentIdx === 0) goUp(activePane);
          else if (currentEntry) openEntry(activePane, currentEntry);
          return;
        }
        if (e.key.length === 1 && !mod && !e.altKey) {
          e.preventDefault();
          applyQuickSearch(activePane, quickSearch.query + e.key, 0);
          return;
        }
      }

      if (e.key === "Tab") {
        e.preventDefault();
        activatePane(oppositeOf(activePane));
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const nextIdx = Math.min(Math.max(0, totalRows - 1), currentIdx + 1);
        if (e.shiftKey && currentEntry) toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
        setCursors((prev) => ({ ...prev, [activePane]: nextIdx }));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        const nextIdx = Math.max(0, currentIdx - 1);
        if (e.shiftKey && currentEntry) toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
        setCursors((prev) => ({ ...prev, [activePane]: nextIdx }));
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        setCursors((prev) => ({ ...prev, [activePane]: 0 }));
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        setCursors((prev) => ({ ...prev, [activePane]: Math.max(0, totalRows - 1) }));
        return;
      }
      if (e.key === "PageDown") {
        e.preventDefault();
        setCursors((prev) => ({ ...prev, [activePane]: Math.min(Math.max(0, totalRows - 1), currentIdx + 15) }));
        return;
      }
      if (e.key === "PageUp") {
        e.preventDefault();
        setCursors((prev) => ({ ...prev, [activePane]: Math.max(0, currentIdx - 15) }));
        return;
      }
      if (e.key === "Enter" && e.altKey) {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) {
          setDialog({ kind: "properties", path: currentEntry.path });
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (showParent && currentIdx === 0) goUp(activePane);
        else if (currentEntry) openEntry(activePane, currentEntry);
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        goUp(activePane);
        return;
      }
      if (e.key === " " || e.key === "Insert") {
        e.preventDefault();
        if (currentEntry) {
          toggleSelectRow(activePane, currentEntry.path, currentIdx, false);
          if (e.key === " " && currentEntry.isDir && !currentEntry.path.includes("::") && dirSizes[currentEntry.path] === undefined) {
            void sendAction<{ size: number }>({ kind: "dir-size", path: currentEntry.path })
              .then((res) => setDirSizes((prev) => ({ ...prev, [currentEntry.path]: res.size })))
              .catch(() => {});
          }
          setCursors((prev) => ({ ...prev, [activePane]: Math.min(Math.max(0, totalRows - 1), currentIdx + 1) }));
        }
        return;
      }
      if (e.key === "ArrowLeft" && e.altKey) {
        e.preventDefault();
        goBack(activePane);
        return;
      }
      if (e.key === "ArrowRight" && e.altKey) {
        e.preventDefault();
        goForward(activePane);
        return;
      }

      // Function keys (classic Total Commander!)
      if (e.key === "F1" || e.key === "?") {
        e.preventDefault();
        setDialog({ kind: "help" });
        return;
      }
      if (e.key === "F2" && e.shiftKey) {
        e.preventDefault();
        void triggerCompare();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) setDialog({ kind: "rename", entry: currentEntry });
        return;
      }
      if (e.key === "F3") {
        e.preventDefault();
        if (currentEntry && !currentEntry.isDir) setDialog({ kind: "viewer", path: currentEntry.path, mode: "view" });
        return;
      }
      if (e.key === "F4" && e.shiftKey) {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) setDialog({ kind: "mkfile", parentDir: tab.path });
        return;
      }
      if (e.key === "F4") {
        e.preventDefault();
        if (currentEntry && !currentEntry.isDir && !currentEntry.path.includes("::")) {
          setDialog({ kind: "viewer", path: currentEntry.path, mode: "edit" });
        }
        return;
      }
      if (e.key === "F5" && e.altKey) {
        e.preventDefault();
        triggerPack();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        triggerCopyOrMove("copy");
        return;
      }
      if (e.key === "F6" && e.shiftKey) {
        e.preventDefault();
        if (currentEntry && !currentEntry.path.includes("::")) setDialog({ kind: "rename", entry: currentEntry });
        return;
      }
      if (e.key === "F6") {
        e.preventDefault();
        triggerCopyOrMove("move");
        return;
      }
      if (e.key === "F7" && e.altKey) {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) setDialog({ kind: "search", rootPath: tab.path });
        return;
      }
      if (e.key === "F7") {
        e.preventDefault();
        if (!tab.virtualSearch && !tab.path.includes("::")) setDialog({ kind: "mkdir", parentDir: tab.path });
        return;
      }
      if (e.key === "F8" || e.key === "Delete") {
        e.preventDefault();
        triggerDelete(e.shiftKey);
        return;
      }
      if (e.key === "F9" && e.altKey) {
        e.preventDefault();
        triggerUnpack();
        return;
      }

      // Pattern selection (+, -, *)
      if (e.key === "+" && !mod) {
        e.preventDefault();
        setDialog({ kind: "select-pattern", mode: "select" });
        return;
      }
      if (e.key === "-" && !mod) {
        e.preventDefault();
        setDialog({ kind: "select-pattern", mode: "unselect" });
        return;
      }
      if (e.key === "*" && !mod) {
        e.preventDefault();
        setSelections((prev) => {
          const cur = prev[activePane];
          const next = new Set<string>();
          for (const entry of entries) {
            if (!cur.has(entry.path)) next.add(entry.path);
          }
          return { ...prev, [activePane]: next };
        });
        return;
      }
      if (e.key === "/" && !mod) {
        e.preventDefault();
        setFilters((prev) => ({ ...prev, [activePane]: { ...prev[activePane], open: true } }));
        return;
      }
      if (e.altKey && e.key === "=") {
        e.preventDefault();
        mirrorPane();
        return;
      }

      // Ctrl/Cmd shortcuts
      if (mod) {
        const lower = e.key.toLowerCase();
        if (lower === "a") {
          e.preventDefault();
          setSelections((prev) => ({ ...prev, [activePane]: new Set(entries.map((entry) => entry.path)) }));
        } else if (lower === "u") {
          e.preventDefault();
          swapPanes();
        } else if (lower === "m") {
          e.preventDefault();
          triggerMultiRename();
        } else if (lower === "d") {
          e.preventDefault();
          setDialog({ kind: "hotlist" });
        } else if (lower === "h") {
          e.preventDefault();
          toggleHidden();
        } else if (lower === "r") {
          e.preventDefault();
          refreshBoth();
        } else if (lower === "l") {
          e.preventDefault();
          setEditingPathPane(activePane);
        } else if (lower === "s") {
          e.preventDefault();
          setFilters((prev) => ({ ...prev, [activePane]: { ...prev[activePane], open: true } }));
        } else if (lower === "t") {
          e.preventDefault();
          newTab(activePane);
        } else if (lower === "w") {
          e.preventDefault();
          if (panes[activePane].tabs.length > 1) closeTab(activePane, tab.id);
        } else if (e.key === ".") {
          e.preventDefault();
          mirrorPane();
        }
        return;
      }

      // Start Quick Search (type-to-jump) when typing any regular character directly in the file list.
      if (!mod && !e.altKey && e.key.length === 1 && ![" ", "+", "-", "*", "/", "?"].includes(e.key)) {
        e.preventDefault();
        applyQuickSearch(activePane, e.key, 0);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dialog, editingPathPane, quickSearch, panes, activePane, listings, cursors, selections, filters, dirSizes, refreshBoth, applyQuickSearch, activatePane]);

  if (!hostState || !panes || !leftTab || !rightTab) {
    return <div className="pane-empty">Loading Commander…</div>;
  }

  const activeTab = activePane === "left" ? leftTab : rightTab;
  const inWorkspaceTab = hostState.place === "tab";

  return (
    <div ref={shellRef} className="commander-shell" tabIndex={-1}>
      {/* Top Toolbar */}
      <header className="toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn"
            title={`Go to Home (${hostState.homeDir})`}
            onClick={() => navigatePane(activePane, hostState.homeDir)}
          >
            <HomeIcon />
            <span>Home</span>
          </button>
          {hostState.workspaceFolder && (
            <button
              type="button"
              className="tool-btn"
              title={`Go to workspace (${hostState.workspaceFolder})`}
              onClick={() => navigatePane(activePane, hostState.workspaceFolder!)}
            >
              <span>Workspace</span>
            </button>
          )}
          <button type="button" className="tool-btn" title="Go to root (/)" onClick={() => navigatePane(activePane, "/")}>
            <span>/</span>
          </button>
          {hostState.workspaces.length > 0 && (
            <select
              className="workspace-select"
              aria-label="Jump to Mirador workspace"
              value=""
              onChange={(e) => {
                if (e.target.value) navigatePane(activePane, e.target.value);
              }}
            >
              <option value="">Workspaces…</option>
              {hostState.workspaces.map((ws) => (
                <option key={ws.id} value={ws.folder}>
                  {ws.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="toolbar-sep" />

        <div className="toolbar-group">
          <button type="button" className="tool-btn" title="Directory Hotlist (Ctrl+D)" onClick={() => setDialog({ kind: "hotlist" })}>
            <StarIcon />
            <span>Hotlist</span>
          </button>
          <button type="button" className="tool-btn" title="Swap panes (Ctrl+U)" onClick={swapPanes}>
            <SwapIcon />
            <span>Swap</span>
          </button>
          <button type="button" className="tool-btn" title="Compare directories (Shift+F2)" onClick={() => void triggerCompare()}>
            <CompareIcon />
            <span>Compare</span>
          </button>
          <button
            type="button"
            className="tool-btn"
            title="Find files (Alt+F7)"
            onClick={() => setDialog({ kind: "search", rootPath: activeTab.virtualSearch ? (hostState.workspaceFolder ?? hostState.homeDir) : activeTab.path.split("::")[0]! })}
          >
            <SearchIcon />
            <span>Search</span>
          </button>
          <button type="button" className="tool-btn" title="Multi-Rename Tool (Ctrl+M)" onClick={triggerMultiRename}>
            <span>Multi-Rename</span>
          </button>
          <button
            type="button"
            className={`tool-btn ${activeTab.showHidden ? "toggled" : ""}`}
            title="Toggle hidden files (Ctrl+H)"
            onClick={toggleHidden}
          >
            <EyeIcon />
            <span>Hidden</span>
          </button>
          <button type="button" className="tool-btn" title="Refresh both panes (Ctrl+R)" onClick={refreshBoth}>
            <RefreshIcon />
          </button>
        </div>

        <div className="spacer" />

        {inWorkspaceTab && (
          <div className="toolbar-group">
            <button type="button" className="tool-btn accent-btn" title="Add selected file paths to chat composer" onClick={() => void addSelectedToComposer()}>
              <ChatIcon />
              <span>To composer</span>
            </button>
            <button type="button" className="tool-btn accent-btn" title="Ask Mirador agent about selected files" onClick={openAskAgent}>
              <span>Ask agent</span>
            </button>
          </div>
        )}

        <button type="button" className="tool-btn" title="Keyboard shortcuts (F1 or ?)" onClick={() => setDialog({ kind: "help" })}>
          <span>?</span>
        </button>
      </header>

      {/* Dual Panes */}
      <div ref={panesContainerRef} className="panes-container">
        <div style={{ width: `${splitRatio * 100}%`, flexShrink: 0, display: "flex", minWidth: 220, overflow: "hidden" }}>
          <PaneView
            paneId="left"
            active={activePane === "left"}
            pane={panes.left}
            tab={leftTab}
            listing={listings.left}
            loading={loadingPane.left}
            selected={selections.left}
            cursorIndex={cursors.left}
            dirSizes={dirSizes}
            filterOpen={filters.left.open}
            filterText={filters.left.text}
            editingPath={editingPathPane === "left"}
            quickSearch={quickSearchDisplayFor("left")}
            onActivate={() => activatePane("left")}
            onNavigate={(p) => navigatePane("left", p)}
            onBack={() => goBack("left")}
            onForward={() => goForward("left")}
            onUp={() => goUp("left")}
            onSelectTab={(id) => selectTab("left", id)}
            onNewTab={() => newTab("left")}
            onCloseTab={(id) => closeTab("left", id)}
            onSort={(f) => toggleSort("left", f)}
            onCursorChange={(idx) => {
              setQuickSearch(null);
              setCursors((prev) => ({ ...prev, left: idx }));
            }}
            onToggleSelect={(path, idx, range) => toggleSelectRow("left", path, idx, range)}
            onOpenEntry={(entry) => openEntry("left", entry)}
            onFilterToggle={(open) => setFilters((prev) => ({ ...prev, left: { ...prev.left, open } }))}
            onFilterChange={(text) => setFilters((prev) => ({ ...prev, left: { ...prev.left, text } }))}
            onEditingPathChange={(ed) => setEditingPathPane(ed ? "left" : null)}
            onQuickSearchStep={(step) => quickSearch && applyQuickSearch("left", quickSearch.query, step)}
            onQuickSearchClose={() => setQuickSearch(null)}
            onDropEntries={(_src, paths, targetDir, copyMode) => void executeTransfer(copyMode ? "copy" : "move", paths, targetDir, "ask")}
            onContextMenu={(e, entry) => {
              e.preventDefault();
              setActivePane("left");
              setContextMenu({ x: e.clientX, y: e.clientY, paneId: "left", entry });
            }}
          />
        </div>

        <div
          className={`splitter ${draggingSplit ? "dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          onMouseDown={() => setDraggingSplit(true)}
          onDoubleClick={() => {
            setSplitRatio(0.5);
            persistLayout(panes, activePane, 0.5);
          }}
        />

        <div style={{ flex: 1, display: "flex", minWidth: 220, overflow: "hidden" }}>
          <PaneView
            paneId="right"
            active={activePane === "right"}
            pane={panes.right}
            tab={rightTab}
            listing={listings.right}
            loading={loadingPane.right}
            selected={selections.right}
            cursorIndex={cursors.right}
            dirSizes={dirSizes}
            filterOpen={filters.right.open}
            filterText={filters.right.text}
            editingPath={editingPathPane === "right"}
            quickSearch={quickSearchDisplayFor("right")}
            onActivate={() => activatePane("right")}
            onNavigate={(p) => navigatePane("right", p)}
            onBack={() => goBack("right")}
            onForward={() => goForward("right")}
            onUp={() => goUp("right")}
            onSelectTab={(id) => selectTab("right", id)}
            onNewTab={() => newTab("right")}
            onCloseTab={(id) => closeTab("right", id)}
            onSort={(f) => toggleSort("right", f)}
            onCursorChange={(idx) => {
              setQuickSearch(null);
              setCursors((prev) => ({ ...prev, right: idx }));
            }}
            onToggleSelect={(path, idx, range) => toggleSelectRow("right", path, idx, range)}
            onOpenEntry={(entry) => openEntry("right", entry)}
            onFilterToggle={(open) => setFilters((prev) => ({ ...prev, right: { ...prev.right, open } }))}
            onFilterChange={(text) => setFilters((prev) => ({ ...prev, right: { ...prev.right, text } }))}
            onEditingPathChange={(ed) => setEditingPathPane(ed ? "right" : null)}
            onQuickSearchStep={(step) => quickSearch && applyQuickSearch("right", quickSearch.query, step)}
            onQuickSearchClose={() => setQuickSearch(null)}
            onDropEntries={(_src, paths, targetDir, copyMode) => void executeTransfer(copyMode ? "copy" : "move", paths, targetDir, "ask")}
            onContextMenu={(e, entry) => {
              e.preventDefault();
              setActivePane("right");
              setContextMenu({ x: e.clientX, y: e.clientY, paneId: "right", entry });
            }}
          />
        </div>
      </div>

      {/* Bottom Total Commander Function Key Bar */}
      <footer className="fkey-bar">
        <button
          type="button"
          className="fkey-btn"
          onClick={() => {
            const entry = cursorEntryOf(activePane);
            if (entry && !entry.isDir) setDialog({ kind: "viewer", path: entry.path, mode: "view" });
          }}
        >
          <span className="fkey-num">F3</span> View
        </button>
        <button
          type="button"
          className="fkey-btn"
          onClick={() => {
            const entry = cursorEntryOf(activePane);
            if (entry && !entry.isDir && !entry.path.includes("::")) setDialog({ kind: "viewer", path: entry.path, mode: "edit" });
          }}
        >
          <span className="fkey-num">F4</span> Edit
        </button>
        <button type="button" className="fkey-btn" onClick={() => triggerCopyOrMove("copy")}>
          <span className="fkey-num">F5</span> Copy
        </button>
        <button type="button" className="fkey-btn" onClick={() => triggerCopyOrMove("move")}>
          <span className="fkey-num">F6</span> Move
        </button>
        <button
          type="button"
          className="fkey-btn"
          onClick={() => {
            if (!activeTab.virtualSearch && !activeTab.path.includes("::")) setDialog({ kind: "mkdir", parentDir: activeTab.path });
          }}
        >
          <span className="fkey-num">F7</span> Mkdir
        </button>
        <button type="button" className="fkey-btn danger" onClick={() => triggerDelete(false)}>
          <span className="fkey-num">F8</span> Delete
        </button>
        <button type="button" className="fkey-btn" onClick={triggerPack}>
          <span className="fkey-num">A+F5</span> Pack
        </button>
        <button
          type="button"
          className="fkey-btn"
          onClick={() => setDialog({ kind: "search", rootPath: activeTab.virtualSearch ? (hostState.workspaceFolder ?? hostState.homeDir) : activeTab.path.split("::")[0]! })}
        >
          <span className="fkey-num">A+F7</span> Search
        </button>
      </footer>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 210), top: Math.min(contextMenu.y, window.innerHeight - 280) }}
          onClick={() => setContextMenu(null)}
        >
          {contextMenu.entry && !contextMenu.entry.isDir && (
            <>
              <button
                type="button"
                className="context-item"
                onClick={() => setDialog({ kind: "viewer", path: contextMenu.entry!.path, mode: "view" })}
              >
                <span>View</span>
                <span className="context-kbd">F3</span>
              </button>
              {!contextMenu.entry.path.includes("::") && (
                <button
                  type="button"
                  className="context-item"
                  onClick={() => setDialog({ kind: "viewer", path: contextMenu.entry!.path, mode: "edit" })}
                >
                  <span>Edit</span>
                  <span className="context-kbd">F4</span>
                </button>
              )}
            </>
          )}
          {contextMenu.entry && contextMenu.entry.isArchive && (
            <button type="button" className="context-item" onClick={triggerUnpack}>
              <span>Unpack archive…</span>
              <span className="context-kbd">Alt+F9</span>
            </button>
          )}
          {contextMenu.entry && !contextMenu.entry.path.includes("::") && (
            <>
              <button type="button" className="context-item" onClick={() => triggerCopyOrMove("copy")}>
                <span>Copy to other pane</span>
                <span className="context-kbd">F5</span>
              </button>
              <button type="button" className="context-item" onClick={() => triggerCopyOrMove("move")}>
                <span>Move to other pane</span>
                <span className="context-kbd">F6</span>
              </button>
              <button
                type="button"
                className="context-item"
                onClick={() => setDialog({ kind: "rename", entry: contextMenu.entry! })}
              >
                <span>Rename</span>
                <span className="context-kbd">F2</span>
              </button>
              <button type="button" className="context-item" onClick={triggerMultiRename}>
                <span>Multi-Rename…</span>
                <span className="context-kbd">Ctrl+M</span>
              </button>
              <button type="button" className="context-item" onClick={triggerPack}>
                <span>Pack to archive…</span>
                <span className="context-kbd">Alt+F5</span>
              </button>
              <div className="context-sep" />
              <button
                type="button"
                className="context-item"
                onClick={() => {
                  void navigator.clipboard.writeText(contextMenu.entry!.path).then(() => showToast("Copied path"));
                }}
              >
                <span>Copy full path</span>
              </button>
              <button
                type="button"
                className="context-item"
                onClick={() => void sendAction({ kind: "open-external", path: contextMenu.entry!.path, how: "reveal" }).catch((err) => showToast(failureText(err), true))}
              >
                <span>Reveal in OS</span>
              </button>
              <button
                type="button"
                className="context-item"
                onClick={() => setDialog({ kind: "properties", path: contextMenu.entry!.path })}
              >
                <span>Properties</span>
                <span className="context-kbd">Alt+Enter</span>
              </button>
              {inWorkspaceTab && (
                <>
                  <div className="context-sep" />
                  <button type="button" className="context-item" onClick={() => void addSelectedToComposer()}>
                    <span>Add path to composer</span>
                  </button>
                  <button type="button" className="context-item" onClick={openAskAgent}>
                    <span>Ask agent about this</span>
                  </button>
                </>
              )}
              <div className="context-sep" />
              <button type="button" className="context-item danger" onClick={() => triggerDelete(false)}>
                <span>Move to Trash</span>
                <span className="context-kbd">F8</span>
              </button>
            </>
          )}
          {!contextMenu.entry && !activeTab.virtualSearch && !activeTab.path.includes("::") && (
            <>
              <button type="button" className="context-item" onClick={() => setDialog({ kind: "mkdir", parentDir: activeTab.path })}>
                <span>New folder</span>
                <span className="context-kbd">F7</span>
              </button>
              <button type="button" className="context-item" onClick={() => setDialog({ kind: "mkfile", parentDir: activeTab.path })}>
                <span>New file</span>
                <span className="context-kbd">Shift+F4</span>
              </button>
              <button type="button" className="context-item" onClick={mirrorPane}>
                <span>Mirror folder to other pane</span>
                <span className="context-kbd">Alt+=</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Active Modal Dialogs */}
      {dialog?.kind === "viewer" && (
        <ViewerEditorModal
          path={dialog.path}
          initialMode={dialog.mode}
          onClose={() => setDialog(null)}
          onSaved={() => refreshBoth()}
          onToast={(text, failed) => showToast(text, failed)}
        />
      )}

      {(dialog?.kind === "copy" || dialog?.kind === "move") && (
        <TextPromptDialog
          badge={dialog.kind === "copy" ? "F5" : "F6"}
          title={`${dialog.kind === "copy" ? "Copy" : "Move"} ${dialog.sources.length} item${dialog.sources.length === 1 ? "" : "s"}`}
          label="Destination folder"
          initialValue={dialog.destDir}
          confirmLabel={dialog.kind === "copy" ? "Copy" : "Move"}
          hint={dialog.sources.length === 1 ? basenameOf(dialog.sources[0]!) : undefined}
          onConfirm={(dest) => void executeTransfer(dialog.kind, dialog.sources, dest, "ask")}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "conflict" && (
        <ConflictDialog
          operation={dialog.operation}
          conflicts={dialog.conflicts}
          onResolve={(policy) => void executeTransfer(dialog.operation, dialog.sources, dialog.destDir, policy)}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "mkdir" && (
        <TextPromptDialog
          badge="F7"
          title="New folder"
          label={`Create folder in ${dialog.parentDir}`}
          initialValue=""
          confirmLabel="Create"
          hint="Supports nested paths like src/components"
          onConfirm={async (name) => {
            try {
              await sendAction({ kind: "mkdir", parentDir: dialog.parentDir, name });
              setDialog(null);
              refreshBoth();
              showToast(`Created folder ${name}`);
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "mkfile" && (
        <TextPromptDialog
          badge="Shift+F4"
          title="New file"
          label={`Create file in ${dialog.parentDir}`}
          initialValue=""
          confirmLabel="Create & Edit"
          onConfirm={async (name) => {
            try {
              const res = await sendAction<{ path: string }>({ kind: "mkfile", parentDir: dialog.parentDir, name });
              refreshBoth();
              setDialog({ kind: "viewer", path: res.path, mode: "edit" });
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "rename" && (
        <TextPromptDialog
          badge="F2"
          title="Rename"
          label="New name"
          initialValue={dialog.entry.name}
          confirmLabel="Rename"
          selectStem={!dialog.entry.isDir}
          onConfirm={async (newName) => {
            try {
              const res = await sendAction<{ from: string; to: string }>({ kind: "rename", path: dialog.entry.path, newName });
              setDialog(null);
              refreshBoth();
              showToast(`Renamed to ${newName}`, false, { kind: "revert-rename", pairs: [res] });
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "delete" && (
        <DeleteConfirmDialog
          paths={dialog.paths}
          permanent={dialog.permanent}
          onConfirm={(perm) => void executeDelete(dialog.paths, perm)}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "select-pattern" && (
        <TextPromptDialog
          badge={dialog.mode === "select" ? "+" : "-"}
          title={dialog.mode === "select" ? "Select files by pattern" : "Unselect files by pattern"}
          label="Wildcard pattern"
          initialValue="*.*"
          confirmLabel={dialog.mode === "select" ? "Select" : "Unselect"}
          hint="Separate multiple patterns with semicolons, e.g. *.ts;*.tsx"
          onConfirm={(pattern) => {
            const entries = visibleFor(activePane);
            setSelections((prev) => {
              const next = new Set(prev[activePane]);
              for (const entry of entries) {
                if (matchesPattern(entry.name, pattern)) {
                  if (dialog.mode === "select") next.add(entry.path);
                  else next.delete(entry.path);
                }
              }
              return { ...prev, [activePane]: next };
            });
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "search" && (
        <SearchModal
          rootPath={dialog.rootPath}
          onClose={() => setDialog(null)}
          onJumpTo={(entry) => {
            const targetDir = entry.isDir ? entry.path : (entry.dir ?? parentOf(entry.path));
            if (targetDir) navigatePane(activePane, targetDir);
          }}
          onView={(entry) => setDialog({ kind: "viewer", path: entry.path, mode: "view" })}
          onFeedToListbox={(feed: SearchFeed) => {
            newTab(activePane, {
              path: `search://${Date.now()}`,
              title: `Search: ${feed.query}`,
              virtualSearch: feed,
            });
          }}
        />
      )}

      {dialog?.kind === "multi-rename" && (
        <MultiRenameModal
          paths={dialog.paths}
          onClose={() => setDialog(null)}
          onApplied={(result: MultiRenameApplyResult) => {
            setSelections((prev) => ({ ...prev, [activePane]: new Set() }));
            refreshBoth();
            showToast(
              `Renamed ${result.renamed} item${result.renamed === 1 ? "" : "s"}`,
              false,
              result.pairs.length > 0 ? { kind: "revert-rename", pairs: result.pairs } : undefined,
            );
          }}
        />
      )}

      {dialog?.kind === "pack" && (
        <PackDialog
          sources={dialog.sources}
          destDir={dialog.destDir}
          onConfirm={async (destArchivePath: string, format: ArchiveFormat) => {
            try {
              const res = await sendAction<{ archivePath: string; count: number }>({
                kind: "pack",
                sources: dialog.sources,
                destArchivePath,
                format,
              });
              setDialog(null);
              refreshBoth();
              showToast(`Packed ${res.count} item${res.count === 1 ? "" : "s"} into ${basenameOf(res.archivePath)}`);
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "unpack" && (
        <TextPromptDialog
          badge="Alt+F9"
          title={`Unpack ${basenameOf(dialog.archivePath)}`}
          label="Extract to folder"
          initialValue={dialog.destDir}
          confirmLabel="Unpack"
          onConfirm={async (destDir) => {
            try {
              const res = await sendAction<{ extractedCount: number }>({
                kind: "unpack",
                archivePath: dialog.archivePath,
                destDir,
              });
              setDialog(null);
              refreshBoth();
              showToast(`Unpacked ${res.extractedCount} entries into ${basenameOf(destDir)}`);
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "hotlist" && (
        <HotlistDialog
          currentPath={activeTab.path}
          bookmarks={hostState.bookmarks}
          onJump={(path) => navigatePane(activePane, path)}
          onAdd={async (name, path) => {
            try {
              await sendAction({ kind: "add-bookmark", name, path });
              showToast(`Bookmarked ${name || basenameOf(path)}`);
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onRemove={async (id) => {
            try {
              await sendAction({ kind: "remove-bookmark", id });
            } catch (err) {
              showToast(failureText(err), true);
            }
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "properties" && (
        <PropertiesDialog
          path={dialog.path}
          onClose={() => setDialog(null)}
          onChanged={refreshBoth}
          onToast={(text, failed) => showToast(text, failed)}
        />
      )}

      {dialog?.kind === "ask-agent" && (
        <AskAgentDialog
          paths={dialog.paths}
          onPrompt={(text) => void window.mirador.prompt(text).then(() => showToast("Sent to current conversation"), (err) => showToast(failureText(err), true))}
          onStartConversation={(text) =>
            void window.mirador.startConversation(text).then(() => showToast("Started new conversation"), (err) => showToast(failureText(err), true))
          }
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "help" && <HelpDialog onClose={() => setDialog(null)} />}

      {/* Toast with optional Undo */}
      {toast && (
        <div className={`toast ${toast.failed ? "failed" : ""}`} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" className="btn btn-xs btn-primary" onClick={() => void executeUndo(toast.undo!)}>
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// Mount view and inject bundled stylesheet.
const style = document.createElement("style");
style.textContent = viewStyles;
document.head.append(style);

const rootEl = document.createElement("div");
rootEl.id = "root";
document.body.append(rootEl);
createRoot(rootEl).render(<CommanderApp />);
