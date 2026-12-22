import type { ColumnWidths } from "./columns.ts";

export type PaneId = "left" | "right";
export type SortField = "name" | "ext" | "size" | "mtime";
export type SortDir = "asc" | "desc";
export type ConflictPolicy = "ask" | "overwrite" | "skip" | "rename";
export type ArchiveFormat = "zip" | "tar.gz";

export interface ArchiveLocation {
  archivePath: string;
  /** POSIX path inside the archive without leading or trailing slash; "" for archive root. */
  innerPath: string;
}

export interface FileEntry {
  name: string;
  ext: string;
  /** Absolute filesystem path, or virtual archive path `archivePath::innerPath`. */
  path: string;
  /** Containing directory (useful in virtual search result tabs). */
  dir?: string;
  isDir: boolean;
  isSymlink: boolean;
  symlinkTarget?: string;
  isArchive: boolean;
  size: number;
  mtimeMs: number;
  mode: number;
  hidden: boolean;
  readable: boolean;
  /** Optional match snippet for virtual search results. */
  matchLine?: { line: number; text: string };
}

export interface SearchFeed {
  query: string;
  rootPath: string;
  contentQuery?: string;
  entries: FileEntry[];
  truncated: boolean;
}

export interface PaneTabState {
  id: string;
  /** Filesystem path or virtual archive path `archive::inner`, or `search://<id>` when virtualSearch is present. */
  path: string;
  title: string;
  history: string[];
  historyIndex: number;
  sortField: SortField;
  sortDir: SortDir;
  showHidden: boolean;
  virtualSearch?: SearchFeed;
}

export interface PaneState {
  tabs: PaneTabState[];
  activeTabId: string;
}

export interface Bookmark {
  id: string;
  name: string;
  path: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  folder: string;
}

export interface CommanderPrefs {
  splitRatio: number;
  columnWidths: ColumnWidths;
}

export const DEFAULT_PREFS: CommanderPrefs = {
  splitRatio: 0.5,
  columnWidths: {},
};

/** State pushed from the host to the view via mirador.onState. */
export interface CommanderHostState {
  place: "tab" | "window";
  workspaceId: string | null;
  workspaceName: string | null;
  workspaceFolder: string | null;
  workspaces: WorkspaceSummary[];
  homeDir: string;
  platform: string;
  bookmarks: Bookmark[];
  panes: Record<PaneId, PaneState>;
  activePane: PaneId;
  prefs: CommanderPrefs;
  /** Version bumped whenever pane state changes. */
  revision: number;
  /** Bumped when agent activity may have changed files on disk, triggering a non-disruptive pane refresh. */
  fsChangeSeq: number;
  /** View instance id that initiated the latest layout save, so it can ignore its own echo. */
  lastSavedBy?: string;
  /** Optional path to focus on the specified pane after an external commander_open call. */
  pendingFocus?: { pane: PaneId; path: string; seq: number };
}

export interface DirectoryListing {
  path: string;
  parentPath: string | null;
  archive: ArchiveLocation | null;
  entries: FileEntry[];
  error?: string;
}

export interface ConflictItem {
  source: string;
  target: string;
  sourceSize: number;
  sourceMtimeMs: number;
  targetSize: number;
  targetMtimeMs: number;
  sourceIsDir: boolean;
  targetIsDir: boolean;
}

export interface TransferResult {
  done: number;
  skipped: number;
  conflicts: ConflictItem[];
  createdPaths: string[];
}

export interface TrashedItem {
  originalPath: string;
  trashPath: string;
}

export interface DeleteResult {
  deleted: number;
  permanent: boolean;
  trashed: TrashedItem[];
}

export type UndoAction =
  | { kind: "restore-trash"; items: TrashedItem[] }
  | { kind: "revert-rename"; pairs: { from: string; to: string }[] };

export interface PreviewData {
  path: string;
  name: string;
  kind: "text" | "markdown" | "html" | "image" | "audio" | "video" | "binary";
  size: number;
  mtimeMs: number;
  text?: string;
  renderedHtml?: string;
  markdownImages?: Record<string, string>;
  truncated?: boolean;
  language?: string;
  imageDataUrl?: string;
  mediaDataUrl?: string;
  mediaMime?: string;
  mediaTooLarge?: boolean;
  hexOffset?: number;
  hexTotalBytes?: number;
  hexLines?: string[];
  editable: boolean;
  inArchive: boolean;
}

export interface DirSizeResult {
  size: number;
  files: number;
  folders: number;
  cancelled?: boolean;
}

export interface EntryProperties {
  path: string;
  name: string;
  isDir: boolean;
  isSymlink: boolean;
  symlinkTarget?: string;
  size: number;
  dirFileCount?: number;
  dirFolderCount?: number;
  mode: number;
  modeString: string;
  octalMode: string;
  mtimeMs: number;
  birthtimeMs: number;
}

export interface SearchQuery {
  rootPath: string;
  namePattern: string;
  contentPattern: string;
  regex: boolean;
  caseSensitive: boolean;
  includeHidden: boolean;
  skipIgnoredDirs: boolean;
  maxResults?: number;
  searchId?: string;
}

export interface SearchResponse {
  entries: FileEntry[];
  scannedFiles: number;
  scannedDirs: number;
  truncated: boolean;
  cancelled?: boolean;
  durationMs: number;
}

export type CaseTransform = "none" | "lower" | "upper" | "title" | "first";

export interface MultiRenameConfig {
  nameMask: string;
  extMask: string;
  search: string;
  replace: string;
  regex: boolean;
  caseSensitive: boolean;
  caseTransform: CaseTransform;
  counterStart: number;
  counterStep: number;
  counterDigits: number;
}

export const DEFAULT_MULTI_RENAME: MultiRenameConfig = {
  nameMask: "[N]",
  extMask: "[E]",
  search: "",
  replace: "",
  regex: false,
  caseSensitive: false,
  caseTransform: "none",
  counterStart: 1,
  counterStep: 1,
  counterDigits: 1,
};

export interface MultiRenamePreviewRow {
  path: string;
  dir: string;
  oldName: string;
  newName: string;
  newPath: string;
  changed: boolean;
  conflict: string | null;
}

export interface MultiRenameApplyResult {
  renamed: number;
  pairs: { from: string; to: string }[];
}

export interface CompareDirsResult {
  leftMark: string[];
  rightMark: string[];
  summary: string;
}

export interface SelectionRecord {
  activePane: PaneId;
  leftPath: string;
  rightPath: string;
  selectedPaths: string[];
  cursorPath: string | null;
}

export type CommanderAction =
  | { kind: "list"; path: string; showHidden: boolean; sortField: SortField; sortDir: SortDir }
  | { kind: "save-layout"; panes: Record<PaneId, PaneState>; activePane: PaneId; prefs?: Partial<CommanderPrefs>; clientId?: string }
  | { kind: "record-selection"; selection: SelectionRecord }
  | { kind: "copy"; sources: string[]; destDir: string; policy: ConflictPolicy }
  | { kind: "move"; sources: string[]; destDir: string; policy: ConflictPolicy }
  | { kind: "rename"; path: string; newName: string }
  | { kind: "mkdir"; parentDir: string; name: string }
  | { kind: "mkfile"; parentDir: string; name: string }
  | { kind: "delete"; paths: string[]; permanent: boolean }
  | { kind: "undo"; undo: UndoAction }
  | { kind: "preview"; path: string; mode?: "auto" | "text" | "hex"; hexOffset?: number }
  | { kind: "save-file"; path: string; content: string; expectedMtimeMs?: number; force?: boolean }
  | { kind: "properties"; path: string; computeDirSize?: boolean }
  | { kind: "chmod"; path: string; mode: number }
  | { kind: "dir-size"; path: string; calcId?: string }
  | { kind: "dir-size-cancel"; calcId: string }
  | { kind: "search"; query: SearchQuery }
  | { kind: "search-cancel"; searchId: string }
  | { kind: "multi-rename-preview"; paths: string[]; config: MultiRenameConfig }
  | { kind: "multi-rename-apply"; paths: string[]; config: MultiRenameConfig }
  | { kind: "compare-dirs"; leftPath: string; rightPath: string; showHidden: boolean }
  | { kind: "pack"; sources: string[]; destArchivePath: string; format: ArchiveFormat }
  | { kind: "unpack"; archivePath: string; destDir: string }
  | { kind: "add-bookmark"; name: string; path: string }
  | { kind: "remove-bookmark"; id: string }
  | { kind: "open-external"; path: string; how: "editor" | "reveal" | "open" };
