import { useEffect, useRef, useState } from "react";
import type { FileEntry, SearchFeed, SearchResponse } from "../commander/model.ts";
import { failureText, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon, EntryIcon } from "./icons.tsx";

interface SearchModalProps {
  rootPath: string;
  onClose(): void;
  onJumpTo(entry: FileEntry): void;
  onView(entry: FileEntry): void;
  onFeedToListbox(feed: SearchFeed): void;
}

export function SearchModal({ rootPath, onClose, onJumpTo, onView, onFeedToListbox }: SearchModalProps) {
  const [searchRoot, setSearchRoot] = useState(rootPath);
  const [namePattern, setNamePattern] = useState("*");
  const [contentPattern, setContentPattern] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [skipIgnoredDirs, setSkipIgnoredDirs] = useState(true);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const runSearch = async () => {
    setRunning(true);
    setError(null);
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
        },
      });
      setResult(response);
    } catch (err) {
      setError(failureText(err));
    } finally {
      setRunning(false);
    }
  };

  const onEnterRun = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runSearch();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide modal-search" role="dialog" aria-label="Find files">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Alt+F7</span>
            <h2 className="modal-title">Find files</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body search-body">
          <div className="form-grid">
            <label className="field">
              <span>Search for (name / glob)</span>
              <input
                ref={nameRef}
                type="text"
                value={namePattern}
                onChange={(e) => setNamePattern(e.target.value)}
                onKeyDown={onEnterRun}
                placeholder="e.g. *.ts;*.tsx"
              />
            </label>
            <label className="field">
              <span>Search in</span>
              <input type="text" value={searchRoot} onChange={(e) => setSearchRoot(e.target.value)} onKeyDown={onEnterRun} />
            </label>
            <label className="field">
              <span>Find text (inside files)</span>
              <input
                type="text"
                value={contentPattern}
                onChange={(e) => setContentPattern(e.target.value)}
                onKeyDown={onEnterRun}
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
                  {result.truncated ? "+" : ""} item{result.entries.length === 1 ? "" : "s"} (scanned {result.scannedFiles} files in {result.scannedDirs} dirs · {result.durationMs} ms)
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

              <div className="search-results-list" role="listbox" aria-label="Search results">
                {result.entries.length === 0 && <div className="pane-empty">No matching files found.</div>}
                {result.entries.map((entry) => (
                  <div
                    key={entry.path}
                    className="search-result-row"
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
        </div>
      </div>
    </div>
  );
}
