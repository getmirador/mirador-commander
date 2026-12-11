import { useEffect, useRef, useState } from "react";
import type { FileEntry, SearchFeed, SearchResponse } from "../commander/model.ts";
import { failureText, formatSize, sendAction } from "./bridge.ts";
import { EntryIcon } from "./icons.tsx";
import { Modal } from "./Modal.tsx";

interface LastSearchPrefs {
  namePattern: string;
  contentPattern: string;
  regex: boolean;
  caseSensitive: boolean;
  includeHidden: boolean;
  skipIgnoredDirs: boolean;
}

let lastSearchPrefs: LastSearchPrefs = {
  namePattern: "*",
  contentPattern: "",
  regex: false,
  caseSensitive: false,
  includeHidden: false,
  skipIgnoredDirs: true,
};

interface SearchModalProps {
  rootPath: string;
  onClose(): void;
  onJumpTo(entry: FileEntry): void;
  onView(entry: FileEntry): void;
  onFeedToListbox(feed: SearchFeed): void;
}

export function SearchModal({ rootPath, onClose, onJumpTo, onView, onFeedToListbox }: SearchModalProps) {
  const [searchRoot, setSearchRoot] = useState(rootPath);
  const [namePattern, setNamePattern] = useState(lastSearchPrefs.namePattern);
  const [contentPattern, setContentPattern] = useState(lastSearchPrefs.contentPattern);
  const [regex, setRegex] = useState(lastSearchPrefs.regex);
  const [caseSensitive, setCaseSensitive] = useState(lastSearchPrefs.caseSensitive);
  const [includeHidden, setIncludeHidden] = useState(lastSearchPrefs.includeHidden);
  const [skipIgnoredDirs, setSkipIgnoredDirs] = useState(lastSearchPrefs.skipIgnoredDirs);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [cursorIdx, setCursorIdx] = useState(0);

  const nameRef = useRef<HTMLInputElement>(null);
  const activeSearchIdRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
    return () => {
      if (activeSearchIdRef.current) {
        void sendAction({ kind: "search-cancel", searchId: activeSearchIdRef.current }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-search-idx="${cursorIdx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [cursorIdx]);

  const cancelRunningSearch = () => {
    if (!activeSearchIdRef.current) return;
    void sendAction({ kind: "search-cancel", searchId: activeSearchIdRef.current }).catch(() => {});
  };

  const runSearch = async () => {
    lastSearchPrefs = { namePattern, contentPattern, regex, caseSensitive, includeHidden, skipIgnoredDirs };
    const searchId = `srch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    activeSearchIdRef.current = searchId;
    setRunning(true);
    setError(null);
    setCursorIdx(0);
    try {
      const response = await sendAction<SearchResponse>({
        kind: "search",
        query: {
          rootPath: searchRoot.trim() || rootPath,
          namePattern: namePattern.trim() || "*",
          contentPattern,
          regex,
          caseSensitive,
          includeHidden,
          skipIgnoredDirs,
          searchId,
        },
      });
      if (activeSearchIdRef.current === searchId) {
        setResult(response);
      }
    } catch (err) {
      if (activeSearchIdRef.current === searchId) {
        setError(failureText(err));
      }
    } finally {
      if (activeSearchIdRef.current === searchId) {
        activeSearchIdRef.current = null;
        setRunning(false);
      }
    }
  };

  const onInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runSearch();
    } else if (e.key === "ArrowDown" && result && result.entries.length > 0) {
      e.preventDefault();
      listRef.current?.focus();
      setCursorIdx(0);
    }
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (!result || result.entries.length === 0) return;
    const current = result.entries[cursorIdx];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursorIdx((prev) => Math.min(result.entries.length - 1, prev + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursorIdx((prev) => Math.max(0, prev - 1));
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      onJumpTo(current);
      onClose();
    } else if (e.key === "F3" && current && !current.isDir) {
      e.preventDefault();
      onView(current);
    }
  };

  return (
    <Modal
      size="wide"
      className="modal-search"
      bodyClassName="search-body"
      ariaLabel="Find files"
      badge="Alt+F7"
      title="Find files"
      onRequestClose={onClose}
    >
      <div className="form-grid">
        <label className="field">
          <span>Search for (name / glob)</span>
          <input
            ref={nameRef}
            type="text"
            value={namePattern}
            onChange={(e) => setNamePattern(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="e.g. *.ts;*.tsx"
          />
        </label>
        <label className="field">
          <span>Search in</span>
          <input type="text" value={searchRoot} onChange={(e) => setSearchRoot(e.target.value)} onKeyDown={onInputKeyDown} />
        </label>
        <label className="field">
          <span>Find text (inside files)</span>
          <input
            type="text"
            value={contentPattern}
            onChange={(e) => setContentPattern(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Optional content match"
          />
        </label>
      </div>

      <div className="checkbox-row">
        <label className="check">
          <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} />
          RegEx
        </label>
        <label className="check">
          <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
          Case sensitive
        </label>
        <label className="check">
          <input type="checkbox" checked={includeHidden} onChange={(e) => setIncludeHidden(e.target.checked)} />
          Include hidden
        </label>
        <label className="check">
          <input type="checkbox" checked={skipIgnoredDirs} onChange={(e) => setSkipIgnoredDirs(e.target.checked)} />
          Skip .git / node_modules
        </label>
        <div className="spacer" />
        {running && (
          <button type="button" className="btn" onClick={cancelRunningSearch}>
            Cancel
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={running} onClick={() => void runSearch()}>
          {running ? "Searching…" : "Start search"}
        </button>
      </div>

      {error && <div className="pane-error">{error}</div>}

      {result && (
        <div className="search-results-wrap">
          <div className="search-summary">
            <span>
              Found <strong>{result.entries.length}</strong>
              {result.truncated ? "+" : ""} item{result.entries.length === 1 ? "" : "s"}
              {result.cancelled ? " (cancelled)" : ""} (scanned {result.scannedFiles} files in {result.scannedDirs} dirs · {result.durationMs} ms)
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={result.entries.length === 0}
              onClick={() => {
                onFeedToListbox({
                  query: namePattern.trim() || "*",
                  rootPath: searchRoot.trim() || rootPath,
                  contentQuery: contentPattern.trim() || undefined,
                  entries: result.entries,
                  truncated: result.truncated,
                });
                onClose();
              }}
            >
              Feed to listbox
            </button>
          </div>

          <div
            ref={listRef}
            className="search-results-list"
            role="listbox"
            tabIndex={0}
            aria-label="Search results"
            onKeyDown={onListKeyDown}
          >
            {result.entries.length === 0 && <div className="pane-empty">No matching files found.</div>}
            {result.entries.map((entry, idx) => (
              <div
                key={entry.path}
                role="option"
                aria-selected={idx === cursorIdx}
                data-search-idx={idx}
                className={`search-result-row ${idx === cursorIdx ? "cursor" : ""}`}
                onClick={() => setCursorIdx(idx)}
                onDoubleClick={() => {
                  onJumpTo(entry);
                  onClose();
                }}
              >
                <div className="search-result-main">
                  <EntryIcon entry={entry} />
                  <span className="search-result-path" title={entry.path}>
                    {entry.path}
                  </span>
                  {!entry.isDir && <span className="search-result-size">{formatSize(entry.size)}</span>}
                </div>
                {entry.matchLine && (
                  <div className="search-result-snippet">
                    Line {entry.matchLine.line}: <code>{entry.matchLine.text}</code>
                  </div>
                )}
                <div className="search-result-actions">
                  {!entry.isDir && (
                    <button type="button" className="btn btn-xs" onClick={() => onView(entry)}>
                      View
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      onJumpTo(entry);
                      onClose();
                    }}
                  >
                    Go to
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
