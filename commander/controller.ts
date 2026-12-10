import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { CanvasPluginStorage, PluginWorkspace } from "../mirador/api.ts";
import { packArchive, unpackArchive } from "./archives.ts";
import { compareDirectories } from "./compare.ts";
import {
  calculateDirSize,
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
import { searchFiles } from "./search.ts";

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

export function getRecordedSelection(scopeId: string): SelectionRecord | null {
  return selectionByScope.get(scopeId) ?? null;
}

function defaultTab(id: string, folder: string, showHidden: boolean): PaneTabState {
  const safePath = existsSync(folder) ? folder : homedir();
  return {
    id,
    path: safePath,
    title: basename(safePath) || safePath,
    history: [safePath],
    historyIndex: 0,
    sortField: "name",
    sortDir: "asc",
    showHidden,
  };
}

function defaultLayout(initialFolder: string, showHidden: boolean): SavedLayout {
  const leftTab = defaultTab("left-1", initialFolder, showHidden);
  const rightTab = defaultTab("right-1", initialFolder, showHidden);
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
    confirmDelete: typeof record.confirmDelete === "boolean" ? record.confirmDelete : DEFAULT_PREFS.confirmDelete,
    showHiddenDefault: typeof record.showHiddenDefault === "boolean" ? record.showHiddenDefault : DEFAULT_PREFS.showHiddenDefault,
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

function readLayout(storage: CanvasPluginStorage, key: string, fallbackFolder: string, showHidden: boolean): SavedLayout {
  const raw = storage.get(key);
  if (!raw || typeof raw !== "object") return defaultLayout(fallbackFolder, showHidden);
  const saved = raw as Partial<SavedLayout>;
  if (!saved.panes?.left?.tabs?.length || !saved.panes?.right?.tabs?.length) {
    return defaultLayout(fallbackFolder, showHidden);
  }
  return {
    panes: saved.panes,
    activePane: saved.activePane === "right" ? "right" : "left",
    revision: typeof saved.revision === "number" ? saved.revision : 1,
    lastSavedBy: typeof saved.lastSavedBy === "string" ? saved.lastSavedBy : undefined,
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
  const layout = readLayout(options.storage, layoutKey, fallbackFolder, prefs.showHiddenDefault);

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
    lastSavedBy: layout.lastSavedBy,
  };
}

export function setWorkspacePanePaths(
  storage: CanvasPluginStorage,
  sharedStorage: CanvasPluginStorage,
  fallbackFolder: string,
  paths: { left?: string; right?: string; activePane?: PaneId },
): SavedLayout {
  const prefs = readPrefs(sharedStorage);
  const layout = readLayout(storage, LAYOUT_KEY, fallbackFolder, prefs.showHiddenDefault);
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

export function handleCommanderAction(rawAction: unknown, options: ScopeOptions): unknown {
  if (!rawAction || typeof rawAction !== "object" || !("kind" in rawAction)) {
    throw new Error("Invalid commander action.");
  }
  const action = rawAction as CommanderAction;
  const layoutKey = options.place === "tab" ? LAYOUT_KEY : WINDOW_LAYOUT_KEY;

  switch (action.kind) {
    case "list":
      return readDirectory(action.path, action.showHidden, action.sortField, action.sortDir);

    case "save-layout": {
      const current = readLayout(options.storage, layoutKey, options.workspace?.folder ?? homedir(), DEFAULT_PREFS.showHiddenDefault);
      const next: SavedLayout = {
        panes: action.panes,
        activePane: action.activePane,
        revision: (current.revision ?? 1) + 1,
        lastSavedBy: action.clientId,
      };
      options.storage.set(layoutKey, next);
      if (action.prefs) {
        const merged: CommanderPrefs = { ...readPrefs(options.sharedStorage), ...action.prefs };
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
      return { path: makeDirectory(action.parentDir, action.name) };

    case "mkfile":
      return { path: createFile(action.parentDir, action.name) };

    case "delete":
      return deleteEntries(action.paths, action.permanent);

    case "undo": {
      if (action.undo.kind === "restore-trash") {
        return { restored: restoreTrashed(action.undo.items) };
      }
      return { reverted: revertRenamePairs(action.undo.pairs) };
    }

    case "preview":
      return previewFile(action.path, action.mode ?? "auto", action.hexOffset ?? 0);

    case "save-file":
      return saveTextFile(action.path, action.content, action.expectedMtimeMs);

    case "properties":
      return getEntryProperties(action.path, action.computeDirSize ?? false);

    case "chmod":
      chmodEntry(action.path, action.mode);
      return { ok: true };

    case "dir-size":
      return calculateDirSize(action.path);

    case "search":
      return searchFiles(action.query);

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
      openExternally(action.path, action.how);
      return { ok: true };
  }
}
