import { useEffect, useMemo, useRef, useState } from "react";
import type { PreviewData } from "../commander/model.ts";
import { failureText, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon, ExternalLinkIcon } from "./icons.tsx";
import { Modal } from "./Modal.tsx";
import { countFindMatches, PreviewContent } from "./PreviewContent.tsx";

interface ViewerEditorModalProps {
  path: string;
  initialMode: "view" | "edit";
  zIndex?: number;
  onClose(): void;
  onSaved(path: string): void;
  onToast(text: string, failed?: boolean): void;
}

export function ViewerEditorModal({ path, initialMode, zIndex, onClose, onSaved, onToast }: ViewerEditorModalProps) {
  const [mode, setMode] = useState<"view" | "edit">(initialMode);
  const [viewMode, setViewMode] = useState<"auto" | "text" | "hex">("auto");
  const [hexOffset, setHexOffset] = useState(0);
  const [rendered, setRendered] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findOrdinal, setFindOrdinal] = useState(0);

  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [pendingAction, setPendingAction] = useState<"close" | "view" | null>(null);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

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
          setSaveConflict(false);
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
  }, [path, mode, viewMode, hexOffset, reloadNonce]);

  useEffect(() => {
    if (mode === "edit" && !loading) {
      editorRef.current?.focus();
    }
  }, [mode, loading]);

  useEffect(() => {
    if (findOpen) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [findOpen]);

  const isSourceTextVisible =
    mode === "view" &&
    data !== null &&
    data.text !== undefined &&
    (data.kind === "text" || ((data.kind === "markdown" || data.kind === "html") && !rendered));

  const findMatchCount = useMemo(
    () => (isSourceTextVisible ? countFindMatches(data?.text, findQuery) : 0),
    [isSourceTextVisible, data?.text, findQuery],
  );

  useEffect(() => {
    if (findMatchCount === 0) setFindOrdinal(0);
    else if (findOrdinal >= findMatchCount) setFindOrdinal(0);
  }, [findMatchCount, findOrdinal]);

  const handleSave = async (force = false): Promise<boolean> => {
    if (!data || !data.editable || saving) return false;
    setSaving(true);
    try {
      const res = await sendAction<{ mtimeMs: number; size: number }>({
        kind: "save-file",
        path: data.path,
        content: draft,
        expectedMtimeMs: data.mtimeMs,
        force,
      });
      setData({ ...data, text: draft, mtimeMs: res.mtimeMs, size: res.size });
      setDirty(false);
      setSaveConflict(false);
      onSaved(data.path);
      onToast(`Saved ${data.name}`);
      return true;
    } catch (err) {
      const msg = failureText(err);
      if (msg.includes("CONFLICT:")) {
        setSaveConflict(true);
      }
      onToast(msg.replace(/^CONFLICT:\s*/, ""), true);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (mode === "edit" && dirty) {
      setPendingAction("close");
      return;
    }
    onClose();
  };

  const requestSwitchToView = () => {
    if (dirty) {
      setPendingAction("view");
      return;
    }
    setMode("view");
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s" && mode === "edit") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave(false);
      } else if (mod && e.key.toLowerCase() === "f" && isSourceTextVisible) {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        setTimeout(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        }, 0);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mode, data, draft, saving, isSourceTextVisible]);

  const openExternal = async (how: "open" | "editor") => {
    try {
      await sendAction({ kind: "open-external", path, how });
      onToast(how === "open" ? "Opened in OS default app" : "Opened in external editor");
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

  const stepFind = (delta: -1 | 1) => {
    if (findMatchCount === 0) return;
    setFindOrdinal((prev) => (prev + delta + findMatchCount) % findMatchCount);
  };

  const canRenderToggle = mode === "view" && (data?.kind === "markdown" || data?.kind === "html");

  const headerActions = (
    <>
      {canRenderToggle && (
        <button type="button" className={`btn btn-sm ${rendered ? "btn-active" : ""}`} onClick={() => setRendered(!rendered)}>
          {rendered ? "Source" : "Rendered"}
        </button>
      )}
      {isSourceTextVisible && (
        <>
          <button type="button" className={`btn btn-sm ${wrap ? "btn-active" : ""}`} onClick={() => setWrap(!wrap)}>
            Wrap
          </button>
          <button
            type="button"
            className={`btn btn-sm ${findOpen ? "btn-active" : ""}`}
            title="Find in file (Ctrl+F)"
            onClick={() => setFindOpen(!findOpen)}
          >
            Find
          </button>
        </>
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
          <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || saving} onClick={() => void handleSave(false)}>
            {saving ? "Saving…" : "Save (Ctrl+S)"}
          </button>
          <button type="button" className="btn btn-sm" onClick={requestSwitchToView}>
            View
          </button>
        </>
      )}
      {!data?.inArchive && (
        <button
          type="button"
          className="btn btn-sm"
          title="Open with default OS application (e.g. browser for HTML)"
          onClick={() => void openExternal("open")}
        >
          <ExternalLinkIcon />
          <span>Open in OS</span>
        </button>
      )}
      {!data?.inArchive && data?.editable && (
        <button type="button" className="btn btn-sm" onClick={() => void openExternal("editor")}>
          External editor
        </button>
      )}
      {(data?.text !== undefined || data?.hexLines) && (
        <button type="button" className="btn btn-sm" onClick={() => void copyContent()}>
          Copy
        </button>
      )}
    </>
  );

  return (
    <Modal
      size="wide"
      className="modal-viewer"
      bodyClassName="viewer-body"
      ariaLabel={mode === "edit" ? `Edit ${path}` : `View ${path}`}
      badge={mode === "edit" ? "F4 Edit" : "F3 View"}
      title={
        <>
          {data?.name ?? path}
          {dirty && (
            <span className="dirty-dot" title="Unsaved changes">
              {" "}•
            </span>
          )}
        </>
      }
      titleTooltip={path}
      meta={
        data
          ? `${formatSize(data.size)}${data.language ? ` · ${data.language}` : ""}${data.inArchive ? " · inside archive" : ""}`
          : undefined
      }
      headerActions={headerActions}
      zIndex={zIndex}
      onRequestClose={requestClose}
    >
      {pendingAction && (
        <div className="viewer-banner viewer-banner-actions" role="alert">
          <span>You have unsaved changes.</span>
          <div className="viewer-banner-btns">
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={saving}
              onClick={async () => {
                const ok = await handleSave(false);
                if (!ok) return;
                const act = pendingAction;
                setPendingAction(null);
                if (act === "close") onClose();
                else setMode("view");
              }}
            >
              Save &amp; {pendingAction === "close" ? "close" : "view"}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-danger"
              onClick={() => {
                const act = pendingAction;
                setPendingAction(null);
                setDirty(false);
                if (act === "close") onClose();
                else setMode("view");
              }}
            >
              Discard
            </button>
            <button type="button" className="btn btn-xs" onClick={() => setPendingAction(null)}>
              Keep editing
            </button>
          </div>
        </div>
      )}

      {saveConflict && (
        <div className="viewer-banner viewer-banner-actions" role="alert">
          <span>This file changed on disk since you opened it.</span>
          <div className="viewer-banner-btns">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setSaveConflict(false);
                setReloadNonce((n) => n + 1);
              }}
            >
              Reload from disk
            </button>
            <button
              type="button"
              className="btn btn-xs btn-danger"
              disabled={saving}
              onClick={() => void handleSave(true)}
            >
              Overwrite anyway
            </button>
          </div>
        </div>
      )}

      {findOpen && isSourceTextVisible && (
        <div className="viewer-find-bar">
          <input
            ref={findInputRef}
            type="text"
            className="filter-input"
            placeholder="Find in file…"
            aria-label="Find in file"
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindOrdinal(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setFindOpen(false);
              }
            }}
          />
          <span className="qs-count">
            {findQuery.trim() ? (findMatchCount === 0 ? "0/0" : `${findOrdinal + 1}/${findMatchCount}`) : ""}
          </span>
          <button type="button" className="icon-btn" disabled={findMatchCount === 0} title="Previous match" onClick={() => stepFind(-1)}>
            ↑
          </button>
          <button type="button" className="icon-btn" disabled={findMatchCount === 0} title="Next match" onClick={() => stepFind(1)}>
            ↓
          </button>
          <button type="button" className="icon-btn" aria-label="Close find" onClick={() => setFindOpen(false)}>
            <CloseIcon />
          </button>
        </div>
      )}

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
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              const el = e.currentTarget;
              const start = el.selectionStart;
              const end = el.selectionEnd;
              const next = draft.slice(0, start) + "  " + draft.slice(end);
              setDraft(next);
              setDirty(true);
              requestAnimationFrame(() => {
                el.selectionStart = el.selectionEnd = start + 2;
              });
            }
          }}
        />
      )}

      {!loading && !error && data && mode === "view" && (
        <PreviewContent
          data={data}
          rendered={rendered}
          wrap={wrap}
          findQuery={findOpen ? findQuery : ""}
          findOrdinal={findOrdinal}
          onHexOffsetChange={setHexOffset}
          onOpenExternal={() => void openExternal("open")}
        />
      )}
    </Modal>
  );
}
