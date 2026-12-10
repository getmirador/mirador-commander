import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PreviewData } from "../commander/model.ts";
import { failureText, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon } from "./icons.tsx";

interface ViewerEditorModalProps {
  path: string;
  initialMode: "view" | "edit";
  onClose(): void;
  onSaved(path: string): void;
  onToast(text: string, failed?: boolean): void;
}

export function ViewerEditorModal({ path, initialMode, onClose, onSaved, onToast }: ViewerEditorModalProps) {
  const [mode, setMode] = useState<"view" | "edit">(initialMode);
  const [viewMode, setViewMode] = useState<"auto" | "text" | "hex">("auto");
  const [hexOffset, setHexOffset] = useState(0);
  const [renderMd, setRenderMd] = useState(true);
  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const reqMode = mode === "edit" ? "text" : viewMode;
    sendAction<PreviewData>({ kind: "preview", path, mode: reqMode, hexOffset })
      .then((res) => {
        if (!active) return;
        setData(res);
        if (res.text !== undefined) {
          setDraft(res.text);
          setDirty(false);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(failureText(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, mode, viewMode, hexOffset]);

  useEffect(() => {
    if (mode === "edit" && !loading) {
      editorRef.current?.focus();
    }
  }, [mode, loading]);

  const handleSave = async () => {
    if (!data || !data.editable || saving) return;
    setSaving(true);
    try {
      const res = await sendAction<{ mtimeMs: number; size: number }>({
        kind: "save-file",
        path: data.path,
        content: draft,
        expectedMtimeMs: data.mtimeMs,
      });
      setData({ ...data, text: draft, mtimeMs: res.mtimeMs, size: res.size });
      setDirty(false);
      onSaved(data.path);
      onToast(`Saved ${data.name}`);
    } catch (err) {
      onToast(failureText(err), true);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && mode === "edit") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mode, data, draft, saving]);

  const openExternal = async () => {
    try {
      await sendAction({ kind: "open-external", path, how: "editor" });
      onToast("Opened in external editor");
    } catch (err) {
      onToast(failureText(err), true);
    }
  };

  const copyContent = async () => {
    const text = mode === "edit" ? draft : (data?.text ?? data?.hexLines?.join("\n") ?? "");
    try {
      await navigator.clipboard.writeText(text);
      onToast("Copied to clipboard");
    } catch {
      onToast("Could not access clipboard", true);
    }
  };

  const lines = data?.text !== undefined ? data.text.split("\n") : [];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide modal-viewer" role="dialog" aria-label={mode === "edit" ? `Edit ${path}` : `View ${path}`}>
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">{mode === "edit" ? "F4 Edit" : "F3 View"}</span>
            <h2 className="modal-title" title={path}>
              {data?.name ?? path}
              {dirty && <span className="dirty-dot" title="Unsaved changes"> •</span>}
            </h2>
            {data && (
              <span className="modal-meta">
                {formatSize(data.size)}
                {data.language ? ` · ${data.language}` : ""}
                {data.inArchive ? " · inside archive" : ""}
              </span>
            )}
          </div>
          <div className="modal-header-actions">
            {mode === "view" && data?.kind === "markdown" && (
              <button type="button" className={`btn btn-sm ${renderMd ? "btn-active" : ""}`} onClick={() => setRenderMd(!renderMd)}>
                {renderMd ? "Source" : "Rendered"}
              </button>
            )}
            {mode === "view" && (
              <button
                type="button"
                className={`btn btn-sm ${viewMode === "hex" ? "btn-active" : ""}`}
                onClick={() => {
                  setHexOffset(0);
                  setViewMode(viewMode === "hex" ? "auto" : "hex");
                }}
              >
                {viewMode === "hex" ? "Auto" : "Hex"}
              </button>
            )}
            {mode === "view" && data?.editable && (
              <button type="button" className="btn btn-sm" onClick={() => setMode("edit")}>
                Edit (F4)
              </button>
            )}
            {mode === "edit" && (
              <>
                <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || saving} onClick={() => void handleSave()}>
                  {saving ? "Saving…" : "Save (Ctrl+S)"}
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setMode("view")}>
                  View
                </button>
              </>
            )}
            {!data?.inArchive && (
              <button type="button" className="btn btn-sm" onClick={() => void openExternal()}>
                External editor
              </button>
            )}
            {(data?.text !== undefined || data?.hexLines) && (
              <button type="button" className="btn btn-sm" onClick={() => void copyContent()}>
                Copy
              </button>
            )}
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="modal-body viewer-body">
          {loading && <div className="pane-empty">Loading…</div>}
          {error && <div className="pane-error">{error}</div>}

          {!loading && !error && data && mode === "edit" && (
            <textarea
              ref={editorRef}
              className="editor-textarea"
              spellCheck={false}
              aria-label="File editor"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setDirty(true);
              }}
            />
          )}

          {!loading && !error && data && mode === "view" && data.kind === "image" && data.imageDataUrl && (
            <div className="image-preview">
              <img src={data.imageDataUrl} alt={data.name} />
            </div>
          )}

          {!loading && !error && data && mode === "view" && data.kind === "binary" && data.hexLines && (
            <div className="hex-viewer">
              <div className="hex-bar">
                <span>
                  Bytes {data.hexOffset ?? 0}–{Math.min((data.hexOffset ?? 0) + 4096, data.hexTotalBytes ?? 0)} of {formatSize(data.hexTotalBytes ?? 0)}
                </span>
                <div className="hex-nav">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={(data.hexOffset ?? 0) === 0}
                    onClick={() => setHexOffset(Math.max(0, (data.hexOffset ?? 0) - 4096))}
                  >
                    Prev 4 KB
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={(data.hexOffset ?? 0) + 4096 >= (data.hexTotalBytes ?? 0)}
                    onClick={() => setHexOffset((data.hexOffset ?? 0) + 4096)}
                  >
                    Next 4 KB
                  </button>
                </div>
              </div>
              <pre className="hex-pre">{data.hexLines.join("\n")}</pre>
            </div>
          )}

          {!loading && !error && data && mode === "view" && data.kind === "markdown" && renderMd && data.text !== undefined && (
            <div className="markdown-preview">
              <Markdown remarkPlugins={[remarkGfm]}>{data.text}</Markdown>
            </div>
          )}

          {!loading && !error && data && mode === "view" && (data.kind === "text" || (data.kind === "markdown" && !renderMd)) && data.text !== undefined && (
            <div className="code-viewer">
              {data.truncated && <div className="viewer-banner">Showing the first 512 KB of {formatSize(data.size)}.</div>}
              <div className="code-lines">
                <div className="line-numbers" aria-hidden="true">
                  {lines.map((_, i) => (
                    <div key={i}>{i + 1}</div>
                  ))}
                </div>
                <pre className="code-pre">{data.text}</pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
