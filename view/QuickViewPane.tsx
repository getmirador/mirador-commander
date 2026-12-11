import { useEffect, useRef, useState } from "react";
import type { FileEntry, PreviewData } from "../commander/model.ts";
import { failureText, formatDate, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon, ExternalLinkIcon, FolderIcon } from "./icons.tsx";
import { PreviewContent } from "./PreviewContent.tsx";

interface QuickViewPaneProps {
  entry: FileEntry | null;
  onOpenFull(path: string): void;
  onOpenExternal(path: string): void;
  onClose(): void;
}

export function QuickViewPane({ entry, onOpenFull, onOpenExternal, onClose }: QuickViewPaneProps) {
  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(true);
  const [hexOffset, setHexOffset] = useState(0);
  const seqRef = useRef(0);

  const entryPath = entry && !entry.isDir ? entry.path : null;

  useEffect(() => {
    setHexOffset(0);
    setRendered(true);
  }, [entryPath]);

  useEffect(() => {
    if (!entryPath) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const reqId = ++seqRef.current;
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      void sendAction<PreviewData>({ kind: "preview", path: entryPath, mode: "auto", hexOffset })
        .then((res) => {
          if (seqRef.current !== reqId) return;
          setData(res);
          setLoading(false);
        })
        .catch((err) => {
          if (seqRef.current !== reqId) return;
          setError(failureText(err));
          setLoading(false);
        });
    }, 90);
    return () => clearTimeout(timer);
  }, [entryPath, hexOffset]);

  return (
    <section className="pane quick-view-pane" aria-label="Quick View">
      <div className="quick-view-header">
        <div className="quick-view-title-group">
          <span className="modal-badge">Ctrl+Q</span>
          <span className="quick-view-title" title={entry?.path ?? ""}>
            {entry ? entry.name : "Quick View"}
          </span>
          {data && <span className="modal-meta">{formatSize(data.size)}</span>}
        </div>
        <div className="modal-header-actions">
          {(data?.kind === "html" || data?.kind === "markdown") && (
            <button type="button" className={`btn btn-xs ${rendered ? "btn-active" : ""}`} onClick={() => setRendered(!rendered)}>
              {rendered ? "Source" : "Rendered"}
            </button>
          )}
          {entry && !entry.isDir && !entry.path.includes("::") && (
            <button
              type="button"
              className="btn btn-xs"
              title="Open in OS default app"
              onClick={() => onOpenExternal(entry.path)}
            >
              <ExternalLinkIcon />
              <span>Open</span>
            </button>
          )}
          {entry && !entry.isDir && (
            <button type="button" className="btn btn-xs" onClick={() => onOpenFull(entry.path)}>
              F3
            </button>
          )}
          <button type="button" className="icon-btn" title="Close Quick View (Ctrl+Q)" aria-label="Close Quick View" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </div>

      <div className="quick-view-body">
        {!entry && <div className="pane-empty">Move cursor onto a file to preview it here.</div>}
        {entry?.isDir && (
          <div className="quick-view-folder">
            <FolderIcon />
            <div className="media-card-name">{entry.name}</div>
            <div className="media-card-meta">Folder · {formatDate(entry.mtimeMs)}</div>
            <div className="quick-view-hint">Press Space on a folder to calculate its total size, or Enter to open it.</div>
          </div>
        )}
        {entry && !entry.isDir && loading && !data && <div className="pane-empty">Loading preview…</div>}
        {entry && !entry.isDir && error && <div className="pane-error">{error}</div>}
        {entry && !entry.isDir && !error && data && (
          <PreviewContent
            data={data}
            rendered={rendered}
            wrap
            compact
            onHexOffsetChange={setHexOffset}
            onOpenExternal={() => onOpenExternal(entry.path)}
          />
        )}
      </div>
    </section>
  );
}
