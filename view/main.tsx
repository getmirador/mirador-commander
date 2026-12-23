import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ColumnWidths } from "../commander/columns.ts";
import type {
  ArchiveFormat,
  CommanderHostState,
  CommanderPrefs,
  CompareDirsResult,
  ConflictItem,
  ConflictPolicy,
  DeleteResult,
  DirectoryListing,
  DirSizeResult,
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
import { ContextMenu, type ContextMenuState } from "./ContextMenu.tsx";
import { dirSizeCalcId, dirSizeRunToast, emptyDirSizeRunOutcome } from "./dir-size-run.ts";
import { matchesNativeDragDrop, type NativeDragRecord } from "./drag-out.ts";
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
import { FunctionKeyBar } from "./FunctionKeyBar.tsx";
import { MultiRenameModal } from "./MultiRenameModal.tsx";
import { hasParentRow, PaneView, visibleEntriesOf } from "./Pane.tsx";
import { QuickViewPane } from "./QuickViewPane.tsx";
import { SearchModal } from "./SearchModal.tsx";
import { Toolbar } from "./Toolbar.tsx";
import { useCommanderKeyboard } from "./useCommanderKeyboard.ts";
import { ViewerEditorModal } from "./ViewerEditorModal.tsx";
import viewStyles from "./view.css" with { type: "text" };

const TOAST_MS = 6000;
const FOCUS_REFRESH_COOLDOWN_MS = 1500;
const DIR_SIZE_CONCURRENCY = 4;

interface DirSizeRun {
  calcId: string;
  cancelled: boolean;
  pending: Set<string>;
}

function pathOverlaps(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const aPrefix = a.endsWith("/") ? a : `${a}/`;
  const bPrefix = b.endsWith("/") ? b : `${b}/`;
  return b.startsWith(aPrefix) || a.startsWith(bPrefix);
}

type ActiveDialog =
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

interface ViewerOverlay {
  path: string;
  mode: "view" | "edit";
}

interface ToastState {
  text: string;
  failed: boolean;
  undo?: UndoAction;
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
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>({});
  const [quickView, setQuickView] = useState(false);

  const lastRevisionRef = useRef<number>(0);
  const lastFsSeqRef = useRef<number>(0);
  const lastFocusSeqRef = useRef<number>(0);
  const clientIdRef = useRef<string>(`view-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const listSeqRef = useRef<Record<PaneId, number>>({ left: 0, right: 0 });
  const pendingFocusPathRef = useRef<Record<PaneId, string | null>>({ left: null, right: null });
  const lastAutoRefreshRef = useRef<number>(0);

  const [listings, setListings] = useState<Record<PaneId, DirectoryListing | null>>({ left: null, right: null });
  const [loadingPane, setLoadingPane] = useState<Record<PaneId, boolean>>({ left: false, right: false });
  const [selections, setSelections] = useState<Record<PaneId, Set<string>>>({ left: new Set(), right: new Set() });
  const [cursors, setCursors] = useState<Record<PaneId, number>>({ left: 0, right: 0 });
  const [dirSizes, setDirSizes] = useState<Record<string, DirSizeResult>>({});
  const [calculatingPane, setCalculatingPane] = useState<Record<PaneId, boolean>>({ left: false, right: false });
  const [calculatingCounts, setCalculatingCounts] = useState<Record<string, number>>({});
  const calculatingPaths = useMemo(() => new Set(Object.keys(calculatingCounts)), [calculatingCounts]);
  const dirSizeRunsRef = useRef<Record<PaneId, DirSizeRun | null>>({ left: null, right: null });
  const dirSizeSeqRef = useRef<number>(0);
  const [filters, setFilters] = useState<Record<PaneId, { open: boolean; text: string }>>({
    left: { open: false, text: "" },
    right: { open: false, text: "" },
  });
  const [editingPathPane, setEditingPathPane] = useState<PaneId | null>(null);
  const [quickSearch, setQuickSearch] = useState<{ paneId: PaneId; query: string } | null>(null);
  const [dialog, setDialog] = useState<ActiveDialog | null>(null);
  const [viewerOverlay, setViewerOverlay] = useState<ViewerOverlay | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const shellRef = useRef<HTMLDivElement>(null);
  const nativeDragRef = useRef<NativeDragRecord | null>(null);

  useEffect(() => {
    const clear = () => {
      nativeDragRef.current = null;
    };
    const clearOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") nativeDragRef.current = null;
    };
    const clearIfReleased = (e: PointerEvent) => {
      if (nativeDragRef.current && e.buttons === 0) nativeDragRef.current = null;
    };
    window.addEventListener("pointerdown", clear, true);
    window.addEventListener("keydown", clearOnEscape, true);
    window.addEventListener("pointermove", clearIfReleased, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("pointerdown", clear, true);
      window.removeEventListener("keydown", clearOnEscape, true);
      window.removeEventListener("pointermove", clearIfReleased, true);
      window.removeEventListener("blur", clear);
    };
  }, []);

  const startNativeDrag = useCallback((paneId: PaneId, paths: string[], hasDirectory: boolean) => {
    nativeDragRef.current = { paneId, paths, hasDirectory };
  }, []);

  const consumeNativeDrag = useCallback((dataTransfer: DataTransfer): NativeDragRecord | null => {
    const current = nativeDragRef.current;
    nativeDragRef.current = null;
    return matchesNativeDragDrop(dataTransfer, current) ? current : null;
  }, []);
  const panesContainerRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const focusShell = useCallback(() => {
    shellRef.current?.focus({ preventScroll: true });
  }, []);

  const showToast = useCallback((text: string, failed = false, undo?: UndoAction) => {
    setToast({ text, failed, undo });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  const persistLayout = useCallback((nextPanes: Record<PaneId, PaneState>, nextActive: PaneId, nextPrefs?: Partial<CommanderPrefs>) => {
    void sendAction({
      kind: "save-layout",
      panes: nextPanes,
      activePane: nextActive,
      clientId: clientIdRef.current,
      prefs: nextPrefs,
    }).catch(() => {});
  }, []);

  const refreshPane = useCallback(async (paneId: PaneId, tab: PaneTabState) => {
    if (tab.virtualSearch) return;
    const reqId = ++listSeqRef.current[paneId];
    setLoadingPane((prev) => ({ ...prev, [paneId]: true }));
    try {
      const listing = await sendAction<DirectoryListing>({
        kind: "list",
        path: tab.path,
        showHidden: tab.showHidden,
        sortField: tab.sortField,
        sortDir: tab.sortDir,
      });
      if (listSeqRef.current[paneId] !== reqId) return;
      setListings((prev) => ({ ...prev, [paneId]: listing }));

      // Prune stale selections that no longer exist on disk.
      const existingPaths = new Set(listing.entries.map((e) => e.path));
      setSelections((prev) => {
        const cur = prev[paneId];
        if (cur.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const p of cur) {
          if (existingPaths.has(p)) next.add(p);
          else changed = true;
        }
        return changed ? { ...prev, [paneId]: next } : prev;
      });

      // Focus pending target (e.g. exited subfolder on Backspace or file passed to commander_open).
      const pending = pendingFocusPathRef.current[paneId];
      if (pending) {
        const matchIdx = listing.entries.findIndex((e) => e.path === pending);
        if (matchIdx !== -1) {
          const offset = listing.parentPath ? 1 : 0;
          setCursors((prev) => ({ ...prev, [paneId]: matchIdx + offset }));
        }
        pendingFocusPathRef.current[paneId] = null;
      }
    } catch (err) {
      if (listSeqRef.current[paneId] !== reqId) return;
      setListings((prev) => ({
        ...prev,
        [paneId]: { path: tab.path, parentPath: parentOf(tab.path), archive: null, entries: [], error: failureText(err) },
      }));
    } finally {
      if (listSeqRef.current[paneId] === reqId) {
        setLoadingPane((prev) => ({ ...prev, [paneId]: false }));
      }
    }
  }, []);

  const leftTab = panes ? activeTabOf(panes.left) : null;
  const rightTab = panes ? activeTabOf(panes.right) : null;

  const refreshBoth = useCallback(() => {
    if (leftTab) void refreshPane("left", leftTab);
    if (rightTab) void refreshPane("right", rightTab);
  }, [leftTab, rightTab, refreshPane]);

  const refreshBothRef = useRef(refreshBoth);
  refreshBothRef.current = refreshBoth;

  // Subscribe to Mirador host state.
  useEffect(() => {
    return window.mirador.onState((incoming) => {
      setHostState(incoming);
      const isInitial = lastRevisionRef.current === 0;
      const isExternalChange = incoming.revision !== lastRevisionRef.current && incoming.lastSavedBy !== clientIdRef.current;
      lastRevisionRef.current = incoming.revision;

      if (incoming.pendingFocus && incoming.pendingFocus.seq !== lastFocusSeqRef.current) {
        lastFocusSeqRef.current = incoming.pendingFocus.seq;
        pendingFocusPathRef.current[incoming.pendingFocus.pane] = incoming.pendingFocus.path;
      }

      if (isInitial || isExternalChange) {
        setPanes(incoming.panes);
        setActivePane(incoming.activePane);
        setSplitRatio(incoming.prefs.splitRatio);
        // A new build of the view shows before Mirador restarts, on a host that sends no widths yet.
        if (incoming.prefs.columnWidths) setColumnWidths(incoming.prefs.columnWidths);
      }

      if (!isInitial && incoming.fsChangeSeq !== lastFsSeqRef.current) {
        lastFsSeqRef.current = incoming.fsChangeSeq;
        refreshBothRef.current();
      } else if (isInitial) {
        lastFsSeqRef.current = incoming.fsChangeSeq;
      }
    });
  }, []);

  // Auto-refresh on window focus / tab becoming visible (throttled).
  useEffect(() => {
    const maybeRefresh = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastAutoRefreshRef.current < FOCUS_REFRESH_COOLDOWN_MS) return;
      lastAutoRefreshRef.current = now;
      refreshBothRef.current();
    };
    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", maybeRefresh);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", maybeRefresh);
    };
  }, []);

  useEffect(() => {
    if (leftTab) void refreshPane("left", leftTab);
  }, [leftTab?.path, leftTab?.showHidden, leftTab?.sortField, leftTab?.sortDir, leftTab?.virtualSearch]);

  useEffect(() => {
    if (rightTab) void refreshPane("right", rightTab);
  }, [rightTab?.path, rightTab?.showHidden, rightTab?.sortField, rightTab?.sortDir, rightTab?.virtualSearch]);

  const visibleLeft = useMemo(
    () => (leftTab ? visibleEntriesOf(listings.left, leftTab, filters.left.text, dirSizes) : []),
    [listings.left, leftTab, filters.left.text, dirSizes],
  );
  const visibleRight = useMemo(
    () => (rightTab ? visibleEntriesOf(listings.right, rightTab, filters.right.text, dirSizes) : []),
    [listings.right, rightTab, filters.right.text, dirSizes],
  );

  // Clamp cursors whenever visible row counts shrink (filtering, deleting, external refresh).
  useEffect(() => {
    const leftMax = Math.max(0, visibleLeft.length + (leftTab && hasParentRow(listings.left, leftTab) ? 1 : 0) - 1);
    const rightMax = Math.max(0, visibleRight.length + (rightTab && hasParentRow(listings.right, rightTab) ? 1 : 0) - 1);
    setCursors((prev) => {
      const nextLeft = Math.min(prev.left, leftMax);
      const nextRight = Math.min(prev.right, rightMax);
      if (nextLeft === prev.left && nextRight === prev.right) return prev;
      return { left: nextLeft, right: nextRight };
    });
  }, [visibleLeft.length, visibleRight.length, listings.left?.parentPath, listings.right?.parentPath, leftTab?.virtualSearch, rightTab?.virtualSearch]);

  const visibleFor = (paneId: PaneId) => (paneId === "left" ? visibleLeft : visibleRight);
  const tabFor = (paneId: PaneId) => (paneId === "left" ? leftTab : rightTab);

  const adjustCalculating = useCallback((paths: Iterable<string>, delta: 1 | -1) => {
    setCalculatingCounts((prev) => {
      let next: Record<string, number> | null = null;
      for (const path of paths) {
        const cur = (next ?? prev)[path] ?? 0;
        const updated = cur + delta;
        if (!next) next = { ...prev };
        if (updated <= 0) delete next[path];
        else next[path] = updated;
      }
      return next ?? prev;
    });
  }, []);

  const invalidateDirSizes = useCallback((paths: string[]) => {
    const targets = paths.filter(Boolean);
    if (targets.length === 0) return;
    setDirSizes((prev) => {
      let next: Record<string, DirSizeResult> | null = null;
      for (const key of Object.keys(prev)) {
        if (targets.some((t) => pathOverlaps(key, t))) {
          if (!next) next = { ...prev };
          delete next[key];
        }
      }
      return next ?? prev;
    });
  }, []);

  const cancelPaneDirSizes = useCallback(
    (paneId: PaneId, notify = false) => {
      const run = dirSizeRunsRef.current[paneId];
      if (!run) return;
      run.cancelled = true;
      dirSizeRunsRef.current[paneId] = null;
      setCalculatingPane((prev) => (prev[paneId] ? { ...prev, [paneId]: false } : prev));
      if (run.pending.size > 0) {
        adjustCalculating(run.pending, -1);
        run.pending.clear();
      }
      void sendAction({ kind: "dir-size-cancel", calcId: run.calcId }).catch(() => {});
      if (notify) showToast("Stopped folder size calculation");
    },
    [adjustCalculating, showToast],
  );

  // Stop any host-side directory size walks if the view unmounts.
  useEffect(() => {
    return () => {
      for (const side of ["left", "right"] as const) {
        const run = dirSizeRunsRef.current[side];
        if (run) {
          run.cancelled = true;
          dirSizeRunsRef.current[side] = null;
          void sendAction({ kind: "dir-size-cancel", calcId: run.calcId }).catch(() => {});
        }
      }
    };
  }, []);

  const measureSingleDirSize = useCallback(
    (path: string) => {
      adjustCalculating([path], 1);
      void sendAction<DirSizeResult>({ kind: "dir-size", path })
        .then((res) => {
          if (!res.cancelled) {
            setDirSizes((prev) => ({
              ...prev,
              [path]: { size: res.size, files: res.files, folders: res.folders },
            }));
          }
        })
        .catch((err) => {
          const reason = failureText(err);
          showToast(reason ? `Couldn't measure ${basenameOf(path)}: ${reason}` : `Couldn't measure ${basenameOf(path)}`, true);
        })
        .finally(() => adjustCalculating([path], -1));
    },
    [adjustCalculating, showToast],
  );

  const calculatePaneDirSizes = useCallback(
    async (paneId: PaneId, explicitPaths?: string[]) => {
      if (!explicitPaths && dirSizeRunsRef.current[paneId]) {
        cancelPaneDirSizes(paneId, true);
        return;
      }

      cancelPaneDirSizes(paneId, false);
      const targetDirs = explicitPaths ?? visibleFor(paneId).filter((e) => e.isDir).map((e) => e.path);
      if (targetDirs.length === 0) {
        showToast("No folders to measure in this pane.");
        return;
      }

      const calcId = dirSizeCalcId(clientIdRef.current, paneId, ++dirSizeSeqRef.current);
      const run: DirSizeRun = { calcId, cancelled: false, pending: new Set(targetDirs) };
      dirSizeRunsRef.current[paneId] = run;
      setCalculatingPane((prev) => ({ ...prev, [paneId]: true }));
      adjustCalculating(targetDirs, 1);

      let nextIndex = 0;
      const outcome = emptyDirSizeRunOutcome();

      const worker = async () => {
        while (!run.cancelled) {
          const idx = nextIndex++;
          if (idx >= targetDirs.length) return;
          const path = targetDirs[idx]!;
          try {
            const res = await sendAction<DirSizeResult>({ kind: "dir-size", path, calcId });
            if (run.cancelled) return;
            if (res.cancelled) {
              outcome.cancelledByHost++;
            } else {
              outcome.measured++;
              outcome.totalBytes += res.size;
              setDirSizes((prev) => ({
                ...prev,
                [path]: { size: res.size, files: res.files, folders: res.folders },
              }));
            }
          } catch (err) {
            outcome.failed++;
            outcome.firstFailure ||= failureText(err) || null;
          } finally {
            if (run.pending.delete(path)) adjustCalculating([path], -1);
          }
        }
      };

      const workerCount = Math.min(DIR_SIZE_CONCURRENCY, targetDirs.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (dirSizeRunsRef.current[paneId] === run) {
        dirSizeRunsRef.current[paneId] = null;
        setCalculatingPane((prev) => (prev[paneId] ? { ...prev, [paneId]: false } : prev));
      }
      const summary = run.cancelled ? null : dirSizeRunToast(outcome);
      if (summary) showToast(summary.text, summary.failed);
    },
    [visibleLeft, visibleRight, cancelPaneDirSizes, adjustCalculating, showToast],
  );

  const refreshManual = useCallback(() => {
    cancelPaneDirSizes("left", false);
    cancelPaneDirSizes("right", false);
    const listedDirs = [
      ...(listings.left?.entries ?? []),
      ...(listings.right?.entries ?? []),
    ]
      .filter((e) => e.isDir)
      .map((e) => e.path);
    invalidateDirSizes(listedDirs);
    refreshBoth();
  }, [cancelPaneDirSizes, listings.left, listings.right, invalidateDirSizes, refreshBoth]);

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

  /** Returns explicitly marked *visible* paths in `paneId`, or falls back to the focused cursor item. */
  const targetPathsOf = (paneId: PaneId): string[] => {
    const visibleSet = new Set(visibleFor(paneId).map((e) => e.path));
    const marked = [...selections[paneId]].filter((p) => visibleSet.has(p));
    if (marked.length > 0) return marked;
    const entry = cursorEntryOf(paneId);
    return entry ? [entry.path] : [];
  };

  // Report current selection to host so `commander_state` MCP tool always has fresh data.
  useEffect(() => {
    if (!leftTab || !rightTab) return;
    const cursorEntry = cursorEntryOf(activePane);
    const visibleSet = new Set(visibleFor(activePane).map((e) => e.path));
    const activeSelected = [...selections[activePane]].filter((p) => visibleSet.has(p));
    const timer = setTimeout(() => {
      void sendAction({
        kind: "record-selection",
        selection: {
          activePane,
          leftPath: leftTab.path,
          rightPath: rightTab.path,
          selectedPaths: activeSelected,
          cursorPath: cursorEntry?.path ?? null,
        },
      }).catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [activePane, leftTab?.path, rightTab?.path, selections, cursors, listings, filters]);

  const activatePane = useCallback(
    (paneId: PaneId) => {
      if (activePane !== paneId) {
        setQuickSearch(null);
        setActivePane(paneId);
        if (panes) persistLayout(panes, paneId);
      }
      focusShell();
    },
    [activePane, panes, persistLayout, focusShell],
  );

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
    (paneId: PaneId, nextPath: string, focusChildPath?: string) => {
      cancelPaneDirSizes(paneId, false);
      setQuickSearch(null);
      pendingFocusPathRef.current[paneId] = focusChildPath ?? null;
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
    [cancelPaneDirSizes, updateActiveTab],
  );

  const goBack = (paneId: PaneId) => {
    cancelPaneDirSizes(paneId, false);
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
    cancelPaneDirSizes(paneId, false);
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
    const listing = listings[paneId];
    const parent = listing?.parentPath;
    if (!parent) return;
    // Remember the exited folder (or exited archive) so the cursor lands on it in the parent folder.
    const currentPath = listing.path;
    const exitedTarget = listing.archive && !listing.archive.innerPath ? listing.archive.archivePath : currentPath;
    navigatePane(paneId, parent, exitedTarget);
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
      return { ...prev, [paneId]: { tabs: [...pane.tabs, created], activeTabId: id } };
    });
  };

  const closeTab = (paneId: PaneId, tabId: string) => {
    cancelPaneDirSizes(paneId, false);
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
    cancelPaneDirSizes(paneId, false);
    setQuickSearch(null);
    setSelections((prev) => ({ ...prev, [paneId]: new Set() }));
    setCursors((prev) => ({ ...prev, [paneId]: 0 }));
    updatePanes((prev) => ({ ...prev, [paneId]: { ...prev[paneId], activeTabId: tabId } }));
  };

  const cycleTab = (paneId: PaneId, delta: -1 | 1) => {
    if (!panes) return;
    const pane = panes[paneId];
    if (pane.tabs.length <= 1) return;
    const idx = pane.tabs.findIndex((t) => t.id === pane.activeTabId);
    const nextIdx = (idx + delta + pane.tabs.length) % pane.tabs.length;
    selectTab(paneId, pane.tabs[nextIdx]!.id);
  };

  const toggleSort = (paneId: PaneId, field: SortField) => {
    updateActiveTab(paneId, (tab) => ({
      ...tab,
      sortField: field,
      sortDir: tab.sortField === field && tab.sortDir === "asc" ? "desc" : "asc",
    }));
  };

  const swapPanes = () => {
    cancelPaneDirSizes("left", false);
    cancelPaneDirSizes("right", false);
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
      setViewerOverlay({ path: entry.path, mode: "view" });
    }
  };

  const openInOppositePane = (entry: FileEntry) => {
    const targetPane = oppositeOf(activePane);
    if (quickView) setQuickView(false);
    if (entry.isDir) navigatePane(targetPane, entry.path);
    else if (entry.isArchive) navigatePane(targetPane, `${entry.path}::`);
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

  const defaultDestDir = () => {
    const otherTab = tabFor(oppositeOf(activePane));
    if (otherTab && !otherTab.virtualSearch && !otherTab.path.includes("::")) return otherTab.path;
    return tabFor(activePane)?.path ?? "";
  };

  const executeTransfer = async (operation: "copy" | "move", sources: string[], destDir: string, policy: ConflictPolicy) => {
    try {
      const result = await sendAction<TransferResult>({ kind: operation, sources, destDir, policy });
      if (result.conflicts.length > 0) {
        setDialog({ kind: "conflict", operation, sources, destDir, conflicts: result.conflicts });
        return;
      }
      setDialog(null);
      setSelections((prev) => ({ ...prev, [activePane]: new Set() }));
      invalidateDirSizes([...sources, destDir, ...result.createdPaths]);
      refreshBoth();
      const verb = operation === "copy" ? "Copied" : "Moved";
      const skipText = result.skipped > 0 ? ` (${result.skipped} skipped)` : "";
      showToast(`${verb} ${result.done} item${result.done === 1 ? "" : "s"}${skipText}`);
    } catch (err) {
      showToast(failureText(err), true);
    }
  };

  const triggerCopyOrMove = (operation: "copy" | "move", explicitSources?: string[]) => {
    const sources = explicitSources ?? targetPathsOf(activePane);
    if (sources.length === 0) {
      showToast(`Select a file or folder to ${operation}.`, true);
      return;
    }
    setDialog({ kind: operation, sources, destDir: defaultDestDir() });
  };

  const triggerDelete = (permanent: boolean, explicitPaths?: string[]) => {
    const paths = explicitPaths ?? targetPathsOf(activePane);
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
      invalidateDirSizes(paths);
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
      invalidateDirSizes(
        undo.kind === "restore-trash"
          ? undo.items.map((item) => item.originalPath)
          : undo.pairs.flatMap((pair) => [pair.from, pair.to]),
      );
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
    if (quickView) setQuickView(false);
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

  const triggerPack = (explicitSources?: string[]) => {
    const sources = explicitSources ?? targetPathsOf(activePane);
    if (sources.length === 0) {
      showToast("Select files or folders to pack.", true);
      return;
    }
    setDialog({ kind: "pack", sources, destDir: defaultDestDir() });
  };

  const triggerUnpack = (explicitArchivePath?: string) => {
    const archivePath = explicitArchivePath ?? (() => {
      const entry = cursorEntryOf(activePane);
      return entry?.isArchive ? entry.path : null;
    })();
    if (!archivePath) {
      showToast("Move cursor onto a .zip or .tar archive to unpack.", true);
      return;
    }
    const otherTab = tabFor(oppositeOf(activePane));
    const destDir = otherTab && !otherTab.virtualSearch && !otherTab.path.includes("::") ? otherTab.path : (parentOf(archivePath) ?? "");
    setDialog({ kind: "unpack", archivePath, destDir });
  };

  const triggerMultiRename = (explicitPaths?: string[]) => {
    const paths = (explicitPaths ?? targetPathsOf(activePane)).filter((p) => !p.includes("::"));
    if (paths.length === 0) {
      showToast("Select one or more filesystem items for Multi-Rename.", true);
      return;
    }
    setDialog({ kind: "multi-rename", paths });
  };

  const copyPathsToClipboard = async (paths: string[]) => {
    if (paths.length === 0) {
      showToast("Select a file or folder first.", true);
      return;
    }
    try {
      await navigator.clipboard.writeText(paths.join("\n"));
      showToast(`Copied ${paths.length} path${paths.length === 1 ? "" : "s"}`);
    } catch {
      showToast("Could not access clipboard", true);
    }
  };

  const addSelectedToComposer = async (explicitPaths?: string[]) => {
    const paths = explicitPaths ?? targetPathsOf(activePane);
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

  const openAskAgent = (explicitPaths?: string[]) => {
    const paths = explicitPaths ?? targetPathsOf(activePane);
    if (paths.length === 0) {
      showToast("Select a file or folder first.", true);
      return;
    }
    setDialog({ kind: "ask-agent", paths });
  };

  const openExternal = (path: string, how: "open" | "reveal" | "editor") => {
    void sendAction({ kind: "open-external", path, how })
      .then(() => {
        if (how === "open") showToast(`Opened ${basenameOf(path)} in OS`);
      })
      .catch((err) => showToast(failureText(err), true));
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
      if (panes) persistLayout(panes, activePane, { splitRatio });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingSplit, panes, activePane, splitRatio, persistLayout]);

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

  const activeTab = activePane === "left" ? leftTab : rightTab;
  const searchRootForActive = activeTab
    ? activeTab.virtualSearch
      ? (hostState?.workspaceFolder ?? hostState?.homeDir ?? "/")
      : activeTab.path.split("::")[0]!
    : "/";

  const canOpenWorkspace = typeof window.mirador?.openWorkspace === "function";
  const activeCursorEntry = cursorEntryOf(activePane);
  const workspaceTargetPath: string | null = (() => {
    if (activeCursorEntry && activeCursorEntry.isDir && !activeCursorEntry.path.includes("::")) {
      return activeCursorEntry.path;
    }
    if (activeTab && !activeTab.virtualSearch && !activeTab.path.includes("::")) {
      return activeTab.path;
    }
    return null;
  })();

  const openAsWorkspace = (folderPath: string | null) => {
    const open = window.mirador?.openWorkspace;
    if (typeof open !== "function") {
      showToast("Opening workspaces requires a newer Mirador host.", true);
      return;
    }
    if (!folderPath) {
      showToast("Navigate to a folder to open it as a workspace.");
      return;
    }
    void open(folderPath)
      .then(() => {
        if (hostState?.place === "window") {
          showToast(`Opened "${basenameOf(folderPath)}" as workspace`);
        }
      })
      .catch((err) => showToast(failureText(err), true));
  };

  useCommanderKeyboard({
    disabled: Boolean(dialog || viewerOverlay || editingPathPane || contextMenu),
    panes,
    activePane,
    activeTab,
    entries: visibleFor(activePane),
    listing: listings[activePane],
    cursorIndex: cursors[activePane],
    cursorEntry: cursorEntryOf(activePane),
    quickSearch,
    dirSizes,
    calculatingActivePane: calculatingPane[activePane],
    activatePane,
    setCursor: (paneId, nextIdx) => setCursors((prev) => ({ ...prev, [paneId]: nextIdx })),
    toggleSelectRow,
    selectAll: (paneId) =>
      setSelections((prev) => ({ ...prev, [paneId]: new Set(visibleFor(paneId).map((e) => e.path)) })),
    invertSelection: (paneId) =>
      setSelections((prev) => {
        const cur = prev[paneId];
        const next = new Set<string>();
        for (const entry of visibleFor(paneId)) {
          if (!cur.has(entry.path)) next.add(entry.path);
        }
        return { ...prev, [paneId]: next };
      }),
    setQuickSearch,
    applyQuickSearch,
    goUp,
    goBack,
    goForward,
    openEntry,
    openInOppositePane,
    measureDirSize: measureSingleDirSize,
    calculateAllDirSizes: () => void calculatePaneDirSizes(activePane),
    cancelDirSizes: () => cancelPaneDirSizes(activePane, true),
    openProperties: (path) => setDialog({ kind: "properties", path }),
    openHelp: () => setDialog({ kind: "help" }),
    triggerCompare: () => void triggerCompare(),
    openRename: (entry) => setDialog({ kind: "rename", entry }),
    openViewer: (path, mode) => setViewerOverlay({ path, mode }),
    openMkfile: (parentDir) => setDialog({ kind: "mkfile", parentDir }),
    openMkdir: (parentDir) => setDialog({ kind: "mkdir", parentDir }),
    triggerCopyOrMove: (op) => triggerCopyOrMove(op),
    triggerDelete: (perm) => triggerDelete(perm),
    triggerPack: () => triggerPack(),
    triggerUnpack: () => triggerUnpack(),
    openSearch: (rootPath) => setDialog({ kind: "search", rootPath }),
    openSelectPattern: (mode) => setDialog({ kind: "select-pattern", mode }),
    openFilter: (paneId) => setFilters((prev) => ({ ...prev, [paneId]: { ...prev[paneId], open: true } })),
    mirrorPane,
    swapPanes,
    triggerMultiRename: () => triggerMultiRename(),
    openHotlist: () => setDialog({ kind: "hotlist" }),
    toggleHidden,
    toggleQuickView: () => setQuickView((prev) => !prev),
    refreshBoth: refreshManual,
    editPath: (paneId) => setEditingPathPane(paneId),
    newTab: (paneId) => newTab(paneId),
    closeActiveTab: (paneId) => {
      const tab = tabFor(paneId);
      if (panes && tab && panes[paneId].tabs.length > 1) closeTab(paneId, tab.id);
    },
    cycleTab,
    copySelectedPaths: () => void copyPathsToClipboard(targetPathsOf(activePane)),
    openAsWorkspace: () => openAsWorkspace(workspaceTargetPath),
  });

  if (!hostState || !panes || !leftTab || !rightTab || !activeTab) {
    return <div className="pane-empty">Loading Commander…</div>;
  }

  const inWorkspaceTab = hostState.place === "tab";
  const quickViewSide: PaneId | null = quickView ? oppositeOf(activePane) : null;

  const renderPane = (side: PaneId) => {
    if (quickViewSide === side) {
      return (
        <QuickViewPane
          entry={cursorEntryOf(activePane)}
          onOpenFull={(path) => setViewerOverlay({ path, mode: "view" })}
          onOpenExternal={(path) => openExternal(path, "open")}
          onClose={() => {
            setQuickView(false);
            focusShell();
          }}
        />
      );
    }
    const tab = side === "left" ? leftTab : rightTab;
    return (
      <PaneView
        paneId={side}
        active={activePane === side}
        pane={panes[side]}
        tab={tab}
        listing={listings[side]}
        loading={loadingPane[side]}
        selected={selections[side]}
        cursorIndex={cursors[side]}
        dirSizes={dirSizes}
        calculatingPaths={calculatingPaths}
        calculatingPane={calculatingPane[side]}
        filterOpen={filters[side].open}
        filterText={filters[side].text}
        editingPath={editingPathPane === side}
        quickSearch={quickSearchDisplayFor(side)}
        columnWidths={columnWidths}
        onActivate={() => activatePane(side)}
        onNavigate={(p) => navigatePane(side, p)}
        onBack={() => goBack(side)}
        onForward={() => goForward(side)}
        onUp={() => goUp(side)}
        onSelectTab={(id) => selectTab(side, id)}
        onNewTab={() => newTab(side)}
        onCloseTab={(id) => closeTab(side, id)}
        onSort={(f) => toggleSort(side, f)}
        onColumnsResize={setColumnWidths}
        onColumnsResized={(widths) => {
          setColumnWidths(widths);
          persistLayout(panes, activePane, { columnWidths: widths });
        }}
        onCursorChange={(idx) => {
          setQuickSearch(null);
          setCursors((prev) => ({ ...prev, [side]: idx }));
        }}
        onToggleSelect={(path, idx, range) => toggleSelectRow(side, path, idx, range)}
        onOpenEntry={(entry) => openEntry(side, entry)}
        onFilterToggle={(open) => setFilters((prev) => ({ ...prev, [side]: { ...prev[side], open } }))}
        onFilterChange={(text) => setFilters((prev) => ({ ...prev, [side]: { ...prev[side], text } }))}
        onEditingPathChange={(ed) => setEditingPathPane(ed ? side : null)}
        onQuickSearchStep={(step) => quickSearch && applyQuickSearch(side, quickSearch.query, step)}
        onQuickSearchClose={() => setQuickSearch(null)}
        onDropEntries={(_src, paths, targetDir, copyMode) => void executeTransfer(copyMode ? "copy" : "move", paths, targetDir, "ask")}
        onStartNativeDrag={startNativeDrag}
        onConsumeNativeDrag={consumeNativeDrag}
        onContextMenu={(e, entry) => {
          e.preventDefault();
          setActivePane(side);
          setContextMenu({ x: e.clientX, y: e.clientY, paneId: side, entry });
        }}
        onReturnFocus={focusShell}
      />
    );
  };

  const contextMenuTargets = (() => {
    if (!contextMenu?.entry) return [];
    const { paneId, entry } = contextMenu;
    const visibleSet = new Set(visibleFor(paneId).map((e) => e.path));
    if (selections[paneId].has(entry.path)) {
      const marked = [...selections[paneId]].filter((p) => visibleSet.has(p));
      if (marked.length > 0) return marked;
    }
    return [entry.path];
  })();

  const contextMenuDirTargets = (() => {
    if (!contextMenu?.entry) return [];
    const entriesByPath = new Map(visibleFor(contextMenu.paneId).map((e) => [e.path, e]));
    return contextMenuTargets.filter((p) => entriesByPath.get(p)?.isDir);
  })();

  return (
    <div ref={shellRef} className="commander-shell" tabIndex={-1}>
      <Toolbar
        hostState={hostState}
        activeTab={activeTab}
        quickView={quickView}
        calculatingDirSizes={calculatingPane[activePane]}
        canOpenWorkspace={canOpenWorkspace}
        workspaceTargetPath={workspaceTargetPath}
        onNavigate={(p) => navigatePane(activePane, p)}
        onOpenWorkspace={(p) => openAsWorkspace(p)}
        onOpenHotlist={() => setDialog({ kind: "hotlist" })}
        onSwapPanes={swapPanes}
        onCompare={() => void triggerCompare()}
        onCalculateDirSizes={() => void calculatePaneDirSizes(activePane)}
        onOpenSearch={() => setDialog({ kind: "search", rootPath: searchRootForActive })}
        onMultiRename={() => triggerMultiRename()}
        onToggleHidden={toggleHidden}
        onToggleQuickView={() => setQuickView((prev) => !prev)}
        onRefresh={refreshManual}
        onAddToComposer={() => void addSelectedToComposer()}
        onAskAgent={() => openAskAgent()}
        onOpenHelp={() => setDialog({ kind: "help" })}
        onReturnFocus={focusShell}
      />

      <div ref={panesContainerRef} className="panes-container">
        <div style={{ width: `${splitRatio * 100}%`, flexShrink: 0, display: "flex", minWidth: 220, overflow: "hidden" }}>
          {renderPane("left")}
        </div>

        <div
          className={`splitter ${draggingSplit ? "dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          onMouseDown={() => setDraggingSplit(true)}
          onDoubleClick={() => {
            setSplitRatio(0.5);
            persistLayout(panes, activePane, { splitRatio: 0.5 });
          }}
        />

        <div style={{ flex: 1, display: "flex", minWidth: 220, overflow: "hidden" }}>
          {renderPane("right")}
        </div>
      </div>

      <FunctionKeyBar
        onView={() => {
          const entry = cursorEntryOf(activePane);
          if (entry && !entry.isDir) setViewerOverlay({ path: entry.path, mode: "view" });
        }}
        onEdit={() => {
          const entry = cursorEntryOf(activePane);
          if (entry && !entry.isDir && !entry.path.includes("::")) setViewerOverlay({ path: entry.path, mode: "edit" });
        }}
        onCopy={() => triggerCopyOrMove("copy")}
        onMove={() => triggerCopyOrMove("move")}
        onMkdir={() => {
          if (!activeTab.virtualSearch && !activeTab.path.includes("::")) setDialog({ kind: "mkdir", parentDir: activeTab.path });
        }}
        onDelete={() => triggerDelete(false)}
        onPack={() => triggerPack()}
        onSearch={() => setDialog({ kind: "search", rootPath: searchRootForActive })}
      />

      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          activeTab={activeTab}
          inWorkspaceTab={inWorkspaceTab}
          canOpenWorkspace={canOpenWorkspace}
          targetPaths={contextMenuTargets}
          targetDirPaths={contextMenuDirTargets}
          onClose={() => setContextMenu(null)}
          onView={(path) => setViewerOverlay({ path, mode: "view" })}
          onEdit={(path) => setViewerOverlay({ path, mode: "edit" })}
          onOpenExternal={(path, how) => openExternal(path, how)}
          onOpenWorkspace={(path) => openAsWorkspace(path)}
          onCalculateDirSizes={(paths) => void calculatePaneDirSizes(contextMenu.paneId, paths)}
          onUnpack={(archivePath) => triggerUnpack(archivePath)}
          onCopy={(paths) => triggerCopyOrMove("copy", paths)}
          onMove={(paths) => triggerCopyOrMove("move", paths)}
          onRename={(entry) => setDialog({ kind: "rename", entry })}
          onMultiRename={(paths) => triggerMultiRename(paths)}
          onPack={(paths) => triggerPack(paths)}
          onCopyPaths={(paths) => void copyPathsToClipboard(paths)}
          onProperties={(path) => setDialog({ kind: "properties", path })}
          onAddToComposer={(paths) => void addSelectedToComposer(paths)}
          onAskAgent={(paths) => openAskAgent(paths)}
          onDelete={(paths) => triggerDelete(false, paths)}
          onMkdir={() => setDialog({ kind: "mkdir", parentDir: activeTab.path })}
          onMkfile={() => setDialog({ kind: "mkfile", parentDir: activeTab.path })}
          onMirror={mirrorPane}
        />
      )}

      {(dialog?.kind === "copy" || dialog?.kind === "move") && (
        <TextPromptDialog
          badge={dialog.kind === "copy" ? "F5" : "F6"}
          title={`${dialog.kind === "copy" ? "Copy" : "Move"} ${dialog.sources.length} item${dialog.sources.length === 1 ? "" : "s"}`}
          label="Destination folder"
          initialValue={dialog.destDir}
          confirmLabel={dialog.kind === "copy" ? "Copy" : "Move"}
          hint={
            dialog.sources.length === 1
              ? basenameOf(dialog.sources[0]!)
              : `${dialog.sources.slice(0, 3).map(basenameOf).join(", ")}${dialog.sources.length > 3 ? ` +${dialog.sources.length - 3} more` : ""}`
          }
          onConfirm={(dest) => executeTransfer(dialog.kind, dialog.sources, dest, "ask")}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "conflict" && (
        <ConflictDialog
          operation={dialog.operation}
          conflicts={dialog.conflicts}
          onResolve={(policy) => executeTransfer(dialog.operation, dialog.sources, dialog.destDir, policy)}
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
              const res = await sendAction<{ path: string }>({ kind: "mkdir", parentDir: dialog.parentDir, name });
              pendingFocusPathRef.current[activePane] = res.path;
              setDialog(null);
              invalidateDirSizes([dialog.parentDir, res.path]);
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
              setDialog(null);
              invalidateDirSizes([dialog.parentDir, res.path]);
              refreshBoth();
              setViewerOverlay({ path: res.path, mode: "edit" });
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
              pendingFocusPathRef.current[activePane] = res.to;
              setDialog(null);
              invalidateDirSizes([res.from, res.to]);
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
          onConfirm={(perm) => executeDelete(dialog.paths, perm)}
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
            if (targetDir) navigatePane(activePane, targetDir, entry.isDir ? undefined : entry.path);
          }}
          onView={(entry) => setViewerOverlay({ path: entry.path, mode: "view" })}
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
            invalidateDirSizes(result.pairs.flatMap((pair) => [pair.from, pair.to]));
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
              invalidateDirSizes([res.archivePath]);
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
              invalidateDirSizes([destDir]);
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
          onPrompt={(text) =>
            void window.mirador
              .prompt(text)
              .then(() => showToast("Sent to current conversation"), (err) => showToast(failureText(err), true))
          }
          onStartConversation={(text) =>
            void window.mirador
              .startConversation(text)
              .then(() => showToast("Started new conversation"), (err) => showToast(failureText(err), true))
          }
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "help" && <HelpDialog onClose={() => setDialog(null)} />}

      {/* Stacked Viewer/Editor overlay (can open cleanly above Search without discarding results) */}
      {viewerOverlay && (
        <ViewerEditorModal
          path={viewerOverlay.path}
          initialMode={viewerOverlay.mode}
          zIndex={110}
          onClose={() => setViewerOverlay(null)}
          onSaved={() => {
            invalidateDirSizes([viewerOverlay.path]);
            refreshBoth();
          }}
          onToast={(text, failed) => showToast(text, failed)}
        />
      )}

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

const style = document.createElement("style");
style.textContent = viewStyles;
document.head.append(style);

const rootEl = document.createElement("div");
rootEl.id = "root";
document.body.append(rootEl);
createRoot(rootEl).render(<CommanderApp />);
