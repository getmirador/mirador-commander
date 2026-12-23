import { useEffect, useMemo, useRef, useState } from "react";
import { SIZED_COLUMNS, type ColumnWidths } from "../commander/columns.ts";
import type { DirectoryListing, DirSizeResult, FileEntry, PaneId, PaneState, PaneTabState, SortField } from "../commander/model.ts";
import { matchesPattern } from "../commander/pattern.ts";
import { sortEntries } from "../commander/sort.ts";
import { buildBreadcrumbs, formatDate, formatSize } from "./bridge.ts";
import { ColumnEdge } from "./ColumnEdge.tsx";
import { canUseNativeFileDrag, type NativeDragRecord } from "./drag-out.ts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CloseIcon,
  EntryIcon,
  FilterIcon,
  FolderIcon,
  PlusIcon,
} from "./icons.tsx";

const ROW_HEIGHT = 24;
const VIRTUALIZE_THRESHOLD = 200;
const OVERSCAN_ROWS = 12;

export interface QuickSearchDisplay {
  query: string;
  matchCount: number;
  matchOrdinal: number;
}

export interface PaneViewProps {
  paneId: PaneId;
  active: boolean;
  pane: PaneState;
  tab: PaneTabState;
  listing: DirectoryListing | null;
  loading: boolean;
  selected: Set<string>;
  cursorIndex: number;
  dirSizes: Record<string, DirSizeResult>;
  calculatingPaths: ReadonlySet<string>;
  calculatingPane: boolean;
  filterOpen: boolean;
  filterText: string;
  editingPath: boolean;
  quickSearch: QuickSearchDisplay | null;
  columnWidths: ColumnWidths;
  onActivate(): void;
  onNavigate(path: string): void;
  onBack(): void;
  onForward(): void;
  onUp(): void;
  onSelectTab(tabId: string): void;
  onNewTab(): void;
  onCloseTab(tabId: string): void;
  onSort(field: SortField): void;
  onColumnsResize(widths: ColumnWidths): void;
  onColumnsResized(widths: ColumnWidths): void;
  onCursorChange(index: number): void;
  onToggleSelect(path: string, index: number, range?: boolean): void;
  onOpenEntry(entry: FileEntry): void;
  onFilterToggle(open: boolean): void;
  onFilterChange(text: string): void;
  onEditingPathChange(editing: boolean): void;
  onQuickSearchStep(step: -1 | 1): void;
  onQuickSearchClose(): void;
  onDropEntries(sourcePane: PaneId, paths: string[], targetDir: string, copyMode: boolean): void;
  onStartNativeDrag?(paneId: PaneId, paths: string[], hasDirectory: boolean): void;
  onConsumeNativeDrag?(dataTransfer: DataTransfer): NativeDragRecord | null;
  onContextMenu(e: React.MouseEvent, entry: FileEntry | null): void;
  onReturnFocus(): void;
}

export function visibleEntriesOf(
  listing: DirectoryListing | null,
  tab: PaneTabState,
  filterText: string,
  dirSizes?: Record<string, DirSizeResult>,
): FileEntry[] {
  const raw = tab.virtualSearch ? tab.virtualSearch.entries : (listing?.entries ?? []);
  const q = filterText.trim();
  const filtered = !q
    ? raw
    : (() => {
        const hasWildcard = q.includes("*") || q.includes("?") || q.includes(";");
        const lower = q.toLowerCase();
        return raw.filter((entry) => (hasWildcard ? matchesPattern(entry.name, q) : entry.name.toLowerCase().includes(lower)));
      })();
  if (tab.sortField === "size" || tab.virtualSearch) {
    return sortEntries(filtered, tab.sortField, tab.sortDir, dirSizes);
  }
  return filtered;
}

export function hasParentRow(listing: DirectoryListing | null, tab: PaneTabState): boolean {
  if (tab.virtualSearch) return false;
  return Boolean(listing?.parentPath);
}

function columnWidthProperties(widths: ColumnWidths): React.CSSProperties {
  return Object.fromEntries(Object.entries(widths).map(([column, width]) => [`--col-${column}`, `${width}px`]));
}

export function PaneView(props: PaneViewProps) {
  const {
    paneId,
    active,
    pane,
    tab,
    listing,
    loading,
    selected,
    cursorIndex,
    dirSizes,
    calculatingPaths,
    calculatingPane,
    filterOpen,
    filterText,
    editingPath,
    quickSearch,
    columnWidths,
    onActivate,
    onNavigate,
    onBack,
    onForward,
    onUp,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onSort,
    onColumnsResize,
    onColumnsResized,
    onCursorChange,
    onToggleSelect,
    onOpenEntry,
    onFilterToggle,
    onFilterChange,
    onEditingPathChange,
    onQuickSearchStep,
    onQuickSearchClose,
    onDropEntries,
    onStartNativeDrag,
    onConsumeNativeDrag,
    onContextMenu,
    onReturnFocus,
  } = props;

  const [pathDraft, setPathDraft] = useState(tab.path);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPathDraft(tab.path);
  }, [tab.path]);

  useEffect(() => {
    if (crumbsRef.current) {
      crumbsRef.current.scrollLeft = crumbsRef.current.scrollWidth;
    }
  }, [tab.path, editingPath]);

  useEffect(() => {
    if (editingPath) {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }
  }, [editingPath]);

  useEffect(() => {
    if (filterOpen) {
      filterInputRef.current?.focus();
    }
  }, [filterOpen]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((items) => {
      const h = items[0]?.contentRect.height;
      if (h && h > 0) setViewportHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const entries = useMemo(() => visibleEntriesOf(listing, tab, filterText, dirSizes), [listing, tab, filterText, dirSizes]);
  const showParent = hasParentRow(listing, tab);
  const totalRows = entries.length + (showParent ? 1 : 0);
  const virtualized = totalRows > VIRTUALIZE_THRESHOLD;
  const crumbs = useMemo(() => buildBreadcrumbs(tab.path), [tab.path]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (virtualized) {
      const rowTop = cursorIndex * ROW_HEIGHT;
      const rowBottom = rowTop + ROW_HEIGHT;
      if (rowTop < list.scrollTop) {
        list.scrollTop = rowTop;
      } else if (rowBottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = rowBottom - list.clientHeight;
      }
      return;
    }
    const rowEl = list.querySelector<HTMLElement>(`[data-row-index="${cursorIndex}"]`);
    rowEl?.scrollIntoView({ block: "nearest" });
  }, [cursorIndex, tab.path, virtualized]);

  const stats = useMemo(() => {
    let totalBytes = 0;
    let selectedBytes = 0;
    let selectedCount = 0;
    let folderCount = 0;
    let fileCount = 0;
    for (const entry of entries) {
      const sz = entry.isDir ? (dirSizes[entry.path]?.size ?? 0) : entry.size;
      if (entry.isDir) folderCount++;
      else fileCount++;
      totalBytes += sz;
      if (selected.has(entry.path)) {
        selectedCount++;
        selectedBytes += sz;
      }
    }
    return { totalBytes, selectedBytes, selectedCount, folderCount, fileCount };
  }, [entries, selected, dirSizes]);

  const sortArrow = (field: SortField) => {
    if (tab.sortField !== field) return null;
    return <span className="sort-arrow">{tab.sortDir === "asc" ? "▲" : "▼"}</span>;
  };

  const handleDragStart = (e: React.DragEvent, entry: FileEntry) => {
    const dragPaths = selected.has(entry.path) ? [...selected] : [entry.path];
    if (canUseNativeFileDrag(dragPaths, window.mirador)) {
      e.preventDefault();
      const dirPaths = new Set(entries.filter((item) => item.isDir).map((item) => item.path));
      const hasDirectory = entry.isDir || dragPaths.some((p) => dirPaths.has(p));
      onStartNativeDrag?.(paneId, dragPaths, hasDirectory);
      window.mirador.startFileDrag!(dragPaths);
      return;
    }
    e.dataTransfer.setData("application/x-mirador-commander", JSON.stringify({ paneId, paths: dragPaths }));
    e.dataTransfer.setData("text/plain", dragPaths.join("\n"));
    e.dataTransfer.effectAllowed = "copyMove";
  };

  const handleDrop = (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverDir(null);
    const raw = e.dataTransfer.getData("application/x-mirador-commander");
    if (raw) {
      try {
        const payload = JSON.parse(raw) as { paneId: PaneId; paths: string[] };
        if (!Array.isArray(payload.paths) || payload.paths.length === 0) return;
        onDropEntries(payload.paneId, payload.paths, targetDir, e.altKey || e.ctrlKey || e.metaKey);
      } catch {
        // Ignore invalid drag payload.
      }
      return;
    }
    const nativePayload = onConsumeNativeDrag?.(e.dataTransfer) ?? null;
    if (nativePayload) {
      onDropEntries(nativePayload.paneId, nativePayload.paths, targetDir, e.altKey || e.ctrlKey || e.metaKey);
    }
  };

  const canNativeDrag = typeof window.mirador?.startFileDrag === "function";

  const canBack = tab.historyIndex > 0;
  const canForward = tab.historyIndex < tab.history.length - 1;
  const inArchive = Boolean(listing?.archive);
  const isVirtualSearch = Boolean(tab.virtualSearch);

  // Compute visible slice when virtualizing large directories.
  const startRow = virtualized ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS) : 0;
  const endRow = virtualized
    ? Math.min(totalRows, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS)
    : totalRows;
  const topSpacerPx = virtualized ? startRow * ROW_HEIGHT : 0;
  const bottomSpacerPx = virtualized ? Math.max(0, (totalRows - endRow) * ROW_HEIGHT) : 0;

  const entryStartIdx = Math.max(0, startRow - (showParent ? 1 : 0));
  const entryEndIdx = Math.max(0, endRow - (showParent ? 1 : 0));
  const renderParent = showParent && startRow === 0;
  const renderedEntries = entries.slice(entryStartIdx, entryEndIdx);

  return (
    <section
      className={`pane ${active ? "active" : ""}`}
      data-pane={paneId}
      aria-label={`${paneId === "left" ? "Left" : "Right"} pane`}
      style={columnWidthProperties(columnWidths)}
      onMouseDown={onActivate}
    >
      {/* Folder Tabs */}
      <div className="pane-tabs" role="tablist">
        {pane.tabs.map((t) => {
          const isCurrent = t.id === tab.id;
          return (
            <div
              key={t.id}
              role="tab"
              aria-selected={isCurrent}
              className={`pane-tab ${isCurrent ? "current" : ""}`}
              title={t.path}
              onClick={(e) => {
                e.stopPropagation();
                onActivate();
                onSelectTab(t.id);
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && pane.tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(t.id);
                }
              }}
            >
              {t.virtualSearch && <span className="tab-badge">Search</span>}
              {!t.virtualSearch && t.path.includes("::") && <span className="tab-badge">Arc</span>}
              <span className="pane-tab-title">{t.title}</span>
              {pane.tabs.length > 1 && (
                <button
                  type="button"
                  className="pane-tab-close"
                  aria-label={`Close tab ${t.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(t.id);
                  }}
                >
                  <CloseIcon />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="pane-tab-add"
          title="New folder tab (Ctrl+T)"
          aria-label="New tab"
          onClick={(e) => {
            e.stopPropagation();
            onActivate();
            onNewTab();
          }}
        >
          <PlusIcon />
        </button>
      </div>

      {/* Navigation & Path Bar */}
      <div className="pane-nav">
        <button type="button" className="icon-btn" disabled={!canBack} title="Back (Alt+Left)" aria-label="Back" onClick={onBack}>
          <ArrowLeftIcon />
        </button>
        <button type="button" className="icon-btn" disabled={!canForward} title="Forward (Alt+Right)" aria-label="Forward" onClick={onForward}>
          <ArrowRightIcon />
        </button>
        <button type="button" className="icon-btn" disabled={!showParent} title="Parent folder (Backspace)" aria-label="Parent folder" onClick={onUp}>
          <ArrowUpIcon />
        </button>

        {editingPath ? (
          <input
            ref={pathInputRef}
            type="text"
            className="path-input"
            aria-label="Path"
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                onEditingPathChange(false);
                if (pathDraft.trim()) onNavigate(pathDraft.trim());
                onReturnFocus();
              } else if (e.key === "Escape") {
                setPathDraft(tab.path);
                onEditingPathChange(false);
                onReturnFocus();
              }
            }}
            onBlur={() => {
              onEditingPathChange(false);
            }}
          />
        ) : (
          <div
            ref={crumbsRef}
            className="breadcrumbs"
            title={`${tab.path} — click empty space or press Ctrl+L to edit`}
            onClick={(e) => {
              if (e.target === e.currentTarget) onEditingPathChange(true);
            }}
            onDoubleClick={() => onEditingPathChange(true)}
          >
            {crumbs.map((crumb, idx) => (
              <span key={crumb.path} className="crumb-wrap">
                {idx > 1 && <span className="crumb-sep">/</span>}
                <button
                  type="button"
                  className={`crumb ${crumb.isArchive ? "archive-crumb" : ""}`}
                  onClick={() => {
                    if (!crumb.path.startsWith("search://")) onNavigate(crumb.path);
                    onReturnFocus();
                  }}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>
        )}

        <button
          type="button"
          className={`icon-btn ${filterOpen || filterText ? "toggled" : ""}`}
          title="Quick filter (/ or Ctrl+S)"
          aria-label="Quick filter"
          onClick={() => onFilterToggle(!filterOpen)}
        >
          <FilterIcon />
        </button>
      </div>

      {/* Quick Filter */}
      {filterOpen && (
        <div className="pane-filter">
          <input
            ref={filterInputRef}
            type="text"
            className="filter-input"
            placeholder="Quick filter (e.g. *.ts or text)..."
            aria-label="Quick filter"
            value={filterText}
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                onFilterChange("");
                onFilterToggle(false);
                onReturnFocus();
              } else if (e.key === "Enter") {
                onFilterToggle(false);
                onReturnFocus();
              }
            }}
          />
          {filterText && (
            <button type="button" className="icon-btn" aria-label="Clear filter" onClick={() => onFilterChange("")}>
              <CloseIcon />
            </button>
          )}
        </div>
      )}

      {/* Column Headers */}
      <div className="pane-columns" role="row">
        <button type="button" className="col-hdr col-name" onClick={() => onSort("name")}>
          Name {sortArrow("name")}
        </button>
        <button type="button" className="col-hdr col-ext" onClick={() => onSort("ext")}>
          Ext {sortArrow("ext")}
        </button>
        <button type="button" className="col-hdr col-size" onClick={() => onSort("size")}>
          Size {sortArrow("size")}
        </button>
        <button type="button" className="col-hdr col-date" onClick={() => onSort("mtime")}>
          Date {sortArrow("mtime")}
        </button>
        {SIZED_COLUMNS.map((column) => (
          <ColumnEdge
            key={column}
            column={column}
            columnWidths={columnWidths}
            onResize={onColumnsResize}
            onResized={onColumnsResized}
            onReset={() => onColumnsResized({})}
          />
        ))}
      </div>

      {/* File List */}
      <div
        ref={listRef}
        className={`pane-list ${dragOverDir === tab.path ? "drag-over" : ""}`}
        role="listbox"
        aria-label={`${paneId} file list`}
        onScroll={(e) => {
          if (virtualized) setScrollTop(e.currentTarget.scrollTop);
        }}
        onContextMenu={(e) => onContextMenu(e, null)}
        onDragOver={(e) => {
          if (isVirtualSearch || inArchive) return;
          e.preventDefault();
          setDragOverDir(tab.path);
        }}
        onDragLeave={() => setDragOverDir(null)}
        onDrop={(e) => {
          if (!isVirtualSearch && !inArchive) handleDrop(e, tab.path);
        }}
      >
        {listing?.error && <div className="pane-error">{listing.error}</div>}
        {loading && entries.length === 0 && !listing?.error && <div className="pane-empty">Loading…</div>}

        {topSpacerPx > 0 && <div style={{ height: topSpacerPx }} aria-hidden="true" />}

        {renderParent && (
          <div
            role="option"
            aria-selected={cursorIndex === 0}
            data-row-index={0}
            data-entry-name=".."
            className={`entry-row parent-row ${cursorIndex === 0 ? "cursor" : ""}`}
            onClick={() => onCursorChange(0)}
            onDoubleClick={onUp}
          >
            <span className="cell-name">
              <FolderIcon />
              <span className="entry-label">..</span>
            </span>
            <span className="cell-ext" />
            <span className="cell-size dir-tag">&lt;UP&gt;</span>
            <span className="cell-date" />
          </div>
        )}

        {renderedEntries.map((entry, offsetIdx) => {
          const idx = entryStartIdx + offsetIdx;
          const rowIndex = showParent ? idx + 1 : idx;
          const isCursor = cursorIndex === rowIndex;
          const isMarked = selected.has(entry.path);
          const computedDirSize = dirSizes[entry.path];
          const isCalculatingDir = entry.isDir && calculatingPaths.has(entry.path);
          const sizeTitle = entry.isDir
            ? isCalculatingDir
              ? "Calculating folder size…"
              : computedDirSize !== undefined
                ? `${formatSize(computedDirSize.size)} (${computedDirSize.size.toLocaleString()} bytes) · ${computedDirSize.files} file${computedDirSize.files === 1 ? "" : "s"}, ${computedDirSize.folders} subfolder${computedDirSize.folders === 1 ? "" : "s"}`
                : undefined
            : undefined;

          return (
            <div
              key={entry.path}
              role="option"
              aria-selected={isMarked}
              data-row-index={rowIndex}
              data-entry-path={entry.path}
              data-entry-name={entry.name}
              draggable={!isVirtualSearch || (canNativeDrag && !entry.path.includes("::"))}
              className={`entry-row ${isCursor ? "cursor" : ""} ${isMarked ? "marked" : ""} ${entry.hidden ? "hidden-entry" : ""} ${entry.isDir ? "is-dir" : ""} ${dragOverDir === entry.path ? "drag-over-row" : ""}`}
              onClick={(e) => {
                onCursorChange(rowIndex);
                if (e.metaKey || e.ctrlKey) {
                  onToggleSelect(entry.path, rowIndex, false);
                } else if (e.shiftKey) {
                  onToggleSelect(entry.path, rowIndex, true);
                }
              }}
              onDoubleClick={() => onOpenEntry(entry)}
              onContextMenu={(e) => {
                e.stopPropagation();
                onCursorChange(rowIndex);
                onContextMenu(e, entry);
              }}
              onDragStart={(e) => handleDragStart(e, entry)}
              onDragOver={(e) => {
                if (!entry.isDir || inArchive) return;
                e.preventDefault();
                e.stopPropagation();
                setDragOverDir(entry.path);
              }}
              onDragLeave={() => setDragOverDir(null)}
              onDrop={(e) => {
                if (entry.isDir && !inArchive) handleDrop(e, entry.path);
              }}
            >
              <span className="cell-name" title={entry.symlinkTarget ? `${entry.path} -> ${entry.symlinkTarget}` : entry.path}>
                <EntryIcon entry={entry} />
                <span className="entry-label">
                  {entry.name}
                  {entry.isSymlink && <span className="symlink-arrow"> → {entry.symlinkTarget}</span>}
                  {isVirtualSearch && entry.dir && <span className="search-dir"> {entry.dir}</span>}
                  {entry.matchLine && (
                    <span className="search-snippet">
                      :{entry.matchLine.line} {entry.matchLine.text}
                    </span>
                  )}
                </span>
              </span>
              <span className="cell-ext">{entry.ext}</span>
              <span
                className={`cell-size ${entry.isDir && computedDirSize === undefined ? "dir-tag" : ""} ${isCalculatingDir ? "dir-calculating" : ""}`}
                title={sizeTitle}
              >
                {entry.isDir
                  ? computedDirSize !== undefined
                    ? formatSize(computedDirSize.size)
                    : isCalculatingDir
                      ? "…"
                      : "<DIR>"
                  : formatSize(entry.size)}
              </span>
              <span className="cell-date">{formatDate(entry.mtimeMs)}</span>
            </div>
          );
        })}

        {bottomSpacerPx > 0 && <div style={{ height: bottomSpacerPx }} aria-hidden="true" />}

        {!loading && !listing?.error && entries.length === 0 && (
          <div className="pane-empty">{filterText ? `No entries matching "${filterText}".` : "Empty folder"}</div>
        )}
      </div>

      {/* Quick Search (type-to-jump) bar */}
      {quickSearch && (
        <div
          className={`quick-search-bar ${quickSearch.matchCount === 0 ? "no-match" : ""}`}
          role="status"
          aria-label="Quick search"
        >
          <span className="qs-label">Quick search:</span>
          <span className="qs-query mono">{quickSearch.query}</span>
          <span className="qs-count">
            {quickSearch.matchCount === 0
              ? "No match"
              : `${quickSearch.matchOrdinal + 1}/${quickSearch.matchCount}`}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={quickSearch.matchCount <= 1}
            title="Previous match (↑)"
            aria-label="Previous match"
            onClick={(e) => {
              e.stopPropagation();
              onQuickSearchStep(-1);
            }}
          >
            ↑
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={quickSearch.matchCount <= 1}
            title="Next match (↓)"
            aria-label="Next match"
            onClick={(e) => {
              e.stopPropagation();
              onQuickSearchStep(1);
            }}
          >
            ↓
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Close quick search (Esc)"
            aria-label="Close quick search"
            onClick={(e) => {
              e.stopPropagation();
              onQuickSearchClose();
            }}
          >
            <CloseIcon />
          </button>
        </div>
      )}

      {/* Pane Footer */}
      <div className="pane-footer">
        <span className="footer-stats">
          {stats.selectedCount > 0 ? (
            <>
              <strong>{stats.selectedCount}</strong> / {entries.length} selected ({formatSize(stats.selectedBytes)} / {formatSize(stats.totalBytes)})
            </>
          ) : (
            <>
              {stats.folderCount} folder{stats.folderCount === 1 ? "" : "s"}, {stats.fileCount} file{stats.fileCount === 1 ? "" : "s"} · {formatSize(stats.totalBytes)}
            </>
          )}
        </span>
        <span className="footer-badges">
          {calculatingPane && <span className="pill accent">Calculating sizes…</span>}
          {tab.showHidden && <span className="pill">Hidden</span>}
          {inArchive && <span className="pill accent">Archive</span>}
          {isVirtualSearch && (
            <span className="pill accent">
              Search ({tab.virtualSearch!.entries.length}
              {tab.virtualSearch!.truncated ? "+" : ""})
            </span>
          )}
        </span>
      </div>
    </section>
  );
}
