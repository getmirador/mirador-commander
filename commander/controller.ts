import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { CanvasPluginStorage, PluginWorkspace } from "../mirador/api.ts";
import { packArchive, unpackArchive } from "./archives.ts";
import { columnWidthsFrom, savedColumnWidths } from "./columns.ts";
import { compareDirectories } from "./compare.ts";
import {
  calculateDirSize,
  cancelDirSize,
  chmodEntry,
  copyEntries,
  createFile,
  deleteEntries,
  expandPath,
  getEntryProperties,
  makeDirectory,
  moveEntries,
  openExternally,
  readDirectory,
  renameEntry,
  restoreTrashed,
} from "./fs-ops.ts";
import {
  DEFAULT_PREFS,
  type Bookmark,
  type CommanderAction,
  type CommanderHostState,
  type CommanderPrefs,
  type PaneId,
  type PaneState,
  type PaneTabState,
  type SelectionRecord,
  type WorkspaceSummary,
} from "./model.ts";
import { applyMultiRename, previewMultiRename, revertRenamePairs } from "./multi-rename.ts";
import { previewFile, saveTextFile } from "./preview.ts";
import { cancelSearch, searchFiles } from "./search.ts";

const LAYOUT_KEY = "commander.layout.v1";
const WINDOW_LAYOUT_KEY = "commander.windowLayout.v1";
const BOOKMARKS_KEY = "commander.bookmarks.v1";
const PREFS_KEY = "commander.prefs.v1";

interface SavedLayout {
  panes: Record<PaneId, PaneState>;
  activePane: PaneId;
  revision?: number;
  lastSavedBy?: string;
}

const selectionByScope = new Map<string, SelectionRecord>();
const fsChangeSeqByScope = new Map<string, number>();
const pendingFocusByScope = new Map<string, { pane: PaneId; path: string; seq: number }>();
let focusSeqCounter = 1;

export function getRecordedSelection(scopeId: string): SelectionRecord | null {
  return selectionByScope.get(scopeId) ?? null;
}

export function bumpFsChangeSeq(scopeId: string): number {
  const next = (fsChangeSeqByScope.get(scopeId) ?? 0) + 1;
  fsChangeSeqByScope.set(scopeId, next);
  return next;
}

export function setPendingFocus(scopeId: string, pane: PaneId, path: string): void {
  pendingFocusByScope.set(scopeId, { pane, path, seq: focusSeqCounter++ });
}

function defaultTab(id: string, folder: string): PaneTabState {
  const safePath = existsSync(folder) ? folder : homedir();
  return {
    id,
    path: safePath,
    title: basename(safePath) || safePath,
    history: [safePath],
    historyIndex: 0,
    sortField: "name",
    sortDir: "asc",
    showHidden: false,
  };
}

function defaultLayout(initialFolder: string): SavedLayout {
  const leftTab = defaultTab("left-1", initialFolder);
  const rightTab = defaultTab("right-1", initialFolder);
  return {
    panes: {
      left: { tabs: [leftTab], activeTabId: leftTab.id },
      right: { tabs: [rightTab], activeTabId: rightTab.id },
    },
    activePane: "left",
    revision: 1,
  };
}

function readPrefs(sharedStorage: CanvasPluginStorage): CommanderPrefs {
  const raw = sharedStorage.get(PREFS_KEY);
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFS };
  const record = raw as Partial<CommanderPrefs>;
  return {
    splitRatio: typeof record.splitRatio === "number" && record.splitRatio >= 0.2 && record.splitRatio <= 0.8 ? record.splitRatio : DEFAULT_PREFS.splitRatio,
    columnWidths: columnWidthsFrom(record.columnWidths),
  };
}

function readBookmarks(sharedStorage: CanvasPluginStorage): Bookmark[] {
  const raw = sharedStorage.get(BOOKMARKS_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is Bookmark =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as Bookmark).id === "string" &&
      typeof (item as Bookmark).name === "string" &&
      typeof (item as Bookmark).path === "string",
  );
}

/** Strips transient virtual search results before writing layout to SQLite so storage stays lean. */
function sanitizePaneForStorage(pane: PaneState, paneId: PaneId, fallbackFolder: string): PaneState {
  const realTabs = pane.tabs
    .filter((tab) => !tab.virtualSearch && !tab.path.startsWith("search://"))
    .map((tab) => ({ ...tab, virtualSearch: undefined }));
  if (realTabs.length === 0) {
    const fallback = defaultTab(`${paneId}-1`, fallbackFolder);
    return { tabs: [fallback], activeTabId: fallback.id };
  }
  const activeExists = realTabs.some((t) => t.id === pane.activeTabId);
  return {
    tabs: realTabs,
    activeTabId: activeExists ? pane.activeTabId : realTabs[realTabs.length - 1]!.id,
  };
}

function sanitizePanesForStorage(panes: Record<PaneId, PaneState>, fallbackFolder: string): Record<PaneId, PaneState> {
  return {
    left: sanitizePaneForStorage(panes.left, "left", fallbackFolder),
    right: sanitizePaneForStorage(panes.right, "right", fallbackFolder),
  };
}

function readLayout(storage: CanvasPluginStorage, key: string, fallbackFolder: string): SavedLayout {
  const raw = storage.get(key);
  if (!raw || typeof raw !== "object") return defaultLayout(fallbackFolder);
  const saved = raw as Partial<SavedLayout>;
  if (!saved.panes?.left?.tabs?.length || !saved.panes?.right?.tabs?.length) {
    return defaultLayout(fallbackFolder);
  }
  return {
    panes: sanitizePanesForStorage(saved.panes, fallbackFolder),
    activePane: saved.activePane === "right" ? "right" : "left",
    revision: typeof saved.revision === "number" ? saved.revision : 1,
    lastSavedBy: typeof saved.lastSavedBy === "string" ? saved.lastSavedBy : undefined,
  };
}

export function readStoredPaneSummary(
  storage: CanvasPluginStorage,
  fallbackFolder: string,
): { activePane: PaneId; leftPath: string; rightPath: string } {
  const layout = readLayout(storage, LAYOUT_KEY, fallbackFolder);
  const leftActive = layout.panes.left.tabs.find((t) => t.id === layout.panes.left.activeTabId) ?? layout.panes.left.tabs[0]!;
  const rightActive = layout.panes.right.tabs.find((t) => t.id === layout.panes.right.activeTabId) ?? layout.panes.right.tabs[0]!;
  return {
    activePane: layout.activePane,
    leftPath: leftActive.path,
    rightPath: rightActive.path,
  };
}

export interface ScopeOptions {
  place: "tab" | "window";
  scopeId: string;
  workspace: PluginWorkspace | null;
  workspaces: WorkspaceSummary[];
  storage: CanvasPluginStorage;
  sharedStorage: CanvasPluginStorage;
  onChanged(): void;
}

export function buildHostState(options: ScopeOptions): CommanderHostState {
  const prefs = readPrefs(options.sharedStorage);
  const bookmarks = readBookmarks(options.sharedStorage);
  const layoutKey = options.place === "tab" ? LAYOUT_KEY : WINDOW_LAYOUT_KEY;
  const fallbackFolder = options.workspace?.folder ?? homedir();
  const layout = readLayout(options.storage, layoutKey, fallbackFolder);

  return {
    place: options.place,
    workspaceId: options.workspace?.id ?? null,
    workspaceName: options.workspace?.name ?? null,
    workspaceFolder: options.workspace?.folder ?? null,
    workspaces: options.workspaces,
    homeDir: homedir(),
    platform: process.platform,
    bookmarks,
    panes: layout.panes,
    activePane: layout.activePane,
    prefs,
    revision: layout.revision ?? 1,
    fsChangeSeq: fsChangeSeqByScope.get(options.scopeId) ?? 0,
    lastSavedBy: layout.lastSavedBy,
    pendingFocus: pendingFocusByScope.get(options.scopeId),
  };
}

export function setWorkspacePanePaths(
  storage: CanvasPluginStorage,
  fallbackFolder: string,
  paths: { left?: string; right?: string; activePane?: PaneId },
): SavedLayout {
  const layout = readLayout(storage, LAYOUT_KEY, fallbackFolder);
  const updatePane = (paneId: PaneId, nextPath?: string) => {
    if (!nextPath) return;
    const expanded = expandPath(nextPath, fallbackFolder);
    const pane = layout.panes[paneId];
    const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0]!;
    const trimmedHistory = active.history.slice(0, active.historyIndex + 1);
    if (trimmedHistory[trimmedHistory.length - 1] !== expanded) trimmedHistory.push(expanded);
    const updatedTab: PaneTabState = {
      ...active,
      path: expanded,
      title: basename(expanded) || expanded,
      history: trimmedHistory,
      historyIndex: trimmedHistory.length - 1,
      virtualSearch: undefined,
    };
    layout.panes[paneId] = {
      ...pane,
      tabs: pane.tabs.map((tab) => (tab.id === active.id ? updatedTab : tab)),
      activeTabId: active.id,
    };
  };
  updatePane("left", paths.left);
  updatePane("right", paths.right);
  if (paths.activePane) layout.activePane = paths.activePane;
  layout.revision = (layout.revision ?? 1) + 1;
  layout.lastSavedBy = "tool";
  storage.set(LAYOUT_KEY, layout);
  return layout;
}

export async function handleCommanderAction(rawAction: unknown, options: ScopeOptions): Promise<unknown> {
  if (!rawAction || typeof rawAction !== "object" || !("kind" in rawAction)) {
    throw new Error("Invalid commander action.");
  }
  const action = rawAction as CommanderAction;
  const layoutKey = options.place === "tab" ? LAYOUT_KEY : WINDOW_LAYOUT_KEY;
  const fallbackFolder = options.workspace?.folder ?? homedir();

  switch (action.kind) {
    case "list":
      return readDirectory(action.path, action.showHidden, action.sortField, action.sortDir);

    case "save-layout": {
      const current = readLayout(options.storage, layoutKey, fallbackFolder);
      const next: SavedLayout = {
        panes: sanitizePanesForStorage(action.panes, fallbackFolder),
        activePane: action.activePane,
        revision: (current.revision ?? 1) + 1,
        lastSavedBy: action.clientId,
      };
      options.storage.set(layoutKey, next);
      if (action.prefs) {
        const saved = readPrefs(options.sharedStorage);
        const merged: CommanderPrefs = {
          ...saved,
          ...action.prefs,
          columnWidths: action.prefs.columnWidths ? savedColumnWidths(saved.columnWidths, action.prefs.columnWidths) : saved.columnWidths,
        };
        options.sharedStorage.set(PREFS_KEY, merged);
      }
      options.onChanged();
      return { ok: true };
    }

    case "record-selection":
      selectionByScope.set(options.scopeId, action.selection);
      return { ok: true };

    case "copy":
      return copyEntries(action.sources, action.destDir, action.policy);

    case "move":
      return moveEntries(action.sources, action.destDir, action.policy);

    case "rename":
      return renameEntry(action.path, action.newName);

    case "mkdir":
      return { path: await makeDirectory(action.parentDir, action.name) };

    case "mkfile":
      return { path: await createFile(action.parentDir, action.name) };

    case "delete":
      return deleteEntries(action.paths, action.permanent);

    case "undo": {
      if (action.undo.kind === "restore-trash") {
        return { restored: await restoreTrashed(action.undo.items) };
      }
      return { reverted: await revertRenamePairs(action.undo.pairs) };
    }

    case "preview":
      return previewFile(action.path, action.mode ?? "auto", action.hexOffset ?? 0);

    case "save-file":
      return saveTextFile(action.path, action.content, action.expectedMtimeMs, action.force ?? false);

    case "properties":
      return getEntryProperties(action.path, action.computeDirSize ?? false);

    case "chmod":
      await chmodEntry(action.path, action.mode);
      return { ok: true };

    case "dir-size":
      return calculateDirSize(action.path, action.calcId);

    case "dir-size-cancel":
      return { cancelled: cancelDirSize(action.calcId) };

    case "search":
      return searchFiles(action.query);

    case "search-cancel":
      return { cancelled: cancelSearch(action.searchId) };

    case "multi-rename-preview":
      return previewMultiRename(action.paths, action.config);

    case "multi-rename-apply":
      return applyMultiRename(action.paths, action.config);

    case "compare-dirs":
      return compareDirectories(action.leftPath, action.rightPath, action.showHidden);

    case "pack":
      return packArchive(action.sources, action.destArchivePath, action.format);

    case "unpack":
      return unpackArchive(action.archivePath, action.destDir);

    case "add-bookmark": {
      const target = expandPath(action.path);
      const name = action.name.trim() || basename(target) || target;
      const bookmarks = readBookmarks(options.sharedStorage);
      const filtered = bookmarks.filter((b) => b.path !== target);
      const next: Bookmark[] = [...filtered, { id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name, path: target }];
      options.sharedStorage.set(BOOKMARKS_KEY, next);
      options.onChanged();
      return { bookmarks: next };
    }

    case "remove-bookmark": {
      const bookmarks = readBookmarks(options.sharedStorage).filter((b) => b.id !== action.id);
      options.sharedStorage.set(BOOKMARKS_KEY, bookmarks);
      options.onChanged();
      return { bookmarks };
    }

    case "open-external":
      await openExternally(action.path, action.how);
      return { ok: true };
  }
}
