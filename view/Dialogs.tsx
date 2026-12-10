import { useEffect, useRef, useState } from "react";
import type { ArchiveFormat, Bookmark, ConflictItem, ConflictPolicy, EntryProperties } from "../commander/model.ts";
import { basenameOf, failureText, formatDate, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon } from "./icons.tsx";

function useEscape(onClose: () => void) {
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
}

export function TextPromptDialog({
  badge,
  title,
  label,
  initialValue,
  confirmLabel,
  hint,
  selectStem,
  onConfirm,
  onClose,
}: {
  badge?: string;
  title: string;
  label: string;
  initialValue: string;
  confirmLabel: string;
  hint?: string;
  selectStem?: boolean;
  onConfirm(value: string): void;
  onClose(): void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  useEscape(onClose);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    if (selectStem) {
      const dot = initialValue.lastIndexOf(".");
      if (dot > 0) el.setSelectionRange(0, dot);
      else el.select();
    } else {
      el.select();
    }
  }, []);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-label={title}>
        <div className="modal-header">
          <div className="modal-title-group">
            {badge && <span className="modal-badge">{badge}</span>}
            <h2 className="modal-title">{title}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span>{label}</span>
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  onClose();
                }
              }}
            />
          </label>
          {hint && <p className="field-hint">{hint}</p>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!value.trim()} onClick={submit}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConflictDialog({
  operation,
  conflicts,
  onResolve,
  onClose,
}: {
  operation: "copy" | "move";
  conflicts: ConflictItem[];
  onResolve(policy: Exclude<ConflictPolicy, "ask">): void;
  onClose(): void;
}) {
  useEscape(onClose);
  const first = conflicts[0]!;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-md" role="dialog" aria-label="File already exists">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Conflict</span>
            <h2 className="modal-title">
              {conflicts.length === 1 ? "Target already exists" : `${conflicts.length} items already exist`}
            </h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <p className="dialog-lead">
            While {operation === "copy" ? "copying" : "moving"} to <code className="mono">{first.target}</code>:
          </p>
          <div className="conflict-compare">
            <div className="conflict-card">
              <div className="conflict-label">Source</div>
              <div className="mono">{basenameOf(first.source)}</div>
              <div className="conflict-meta">
                {first.isDir ? "Folder" : formatSize(first.sourceSize)} · {formatDate(first.sourceMtimeMs)}
              </div>
            </div>
            <div className="conflict-card">
              <div className="conflict-label">Existing target</div>
              <div className="mono">{basenameOf(first.target)}</div>
              <div className="conflict-meta">
                {first.isDir ? "Folder" : formatSize(first.targetSize)} · {formatDate(first.targetMtimeMs)}
              </div>
            </div>
          </div>
          {conflicts.length > 1 && (
            <p className="field-hint">
              And {conflicts.length - 1} more conflicting item{conflicts.length - 1 === 1 ? "" : "s"}.
            </p>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <div className="spacer" />
          <button type="button" className="btn" onClick={() => onResolve("skip")}>
            Skip{conflicts.length > 1 ? " all" : ""}
          </button>
          <button type="button" className="btn" onClick={() => onResolve("rename")}>
            Auto-rename
          </button>
          <button type="button" className="btn btn-danger" onClick={() => onResolve("overwrite")}>
            Overwrite{conflicts.length > 1 ? " all" : ""}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DeleteConfirmDialog({
  paths,
  permanent,
  onConfirm,
  onClose,
}: {
  paths: string[];
  permanent: boolean;
  onConfirm(permanent: boolean): void;
  onClose(): void;
}) {
  const [permanently, setPermanently] = useState(permanent);
  const btnRef = useRef<HTMLButtonElement>(null);
  useEscape(onClose);

  useEffect(() => {
    btnRef.current?.focus();
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-label={permanently ? "Delete permanently" : "Move to Trash"}>
        <div className="modal-header">
          <div className="modal-title-group">
            <span className={`modal-badge ${permanently ? "danger" : ""}`}>{permanently ? "Shift+F8" : "F8"}</span>
            <h2 className="modal-title">{permanently ? "Delete permanently" : "Move to Trash"}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <p className="dialog-lead">
            {permanently ? "Permanently delete" : "Move to Trash"}{" "}
            <strong>
              {paths.length === 1 ? basenameOf(paths[0]!) : `${paths.length} items`}
            </strong>
            ?
          </p>
          {paths.length <= 5 && (
            <ul className="path-preview-list">
              {paths.map((p) => (
                <li key={p} className="mono">
                  {basenameOf(p)}
                </li>
              ))}
            </ul>
          )}
          <label className="check" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={permanently} onChange={(e) => setPermanently(e.target.checked)} />
            Delete permanently (skip Trash — cannot undo)
          </label>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button ref={btnRef} type="button" className="btn btn-danger" onClick={() => onConfirm(permanently)}>
            {permanently ? "Delete permanently" : "Move to Trash"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PackDialog({
  sources,
  destDir,
  onConfirm,
  onClose,
}: {
  sources: string[];
  destDir: string;
  onConfirm(destArchivePath: string, format: ArchiveFormat): void;
  onClose(): void;
}) {
  const defaultBase = sources.length === 1 ? basenameOf(sources[0]!).replace(/\.[^.]+$/, "") : "archive";
  const [format, setFormat] = useState<ArchiveFormat>("zip");
  const [archiveName, setArchiveName] = useState(`${defaultBase}.zip`);
  const inputRef = useRef<HTMLInputElement>(null);
  useEscape(onClose);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const changeFormat = (next: ArchiveFormat) => {
    setFormat(next);
    setArchiveName((prev) => {
      const stripped = prev.replace(/\.(zip|tar\.gz|tgz)$/i, "");
      return `${stripped}.${next}`;
    });
  };

  const fullPath = archiveName.startsWith("/") ? archiveName : `${destDir.replace(/\/+$/, "")}/${archiveName}`;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-label="Pack files">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Alt+F5</span>
            <h2 className="modal-title">Pack {sources.length} item{sources.length === 1 ? "" : "s"}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span>Archive name (in {destDir})</span>
            <input
              ref={inputRef}
              type="text"
              value={archiveName}
              onChange={(e) => setArchiveName(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && archiveName.trim()) onConfirm(fullPath, format);
              }}
            />
          </label>
          <div className="radio-row">
            <label className="check">
              <input type="radio" name="pack-format" checked={format === "zip"} onChange={() => changeFormat("zip")} />
              .zip
            </label>
            <label className="check">
              <input type="radio" name="pack-format" checked={format === "tar.gz"} onChange={() => changeFormat("tar.gz")} />
              .tar.gz
            </label>
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!archiveName.trim()} onClick={() => onConfirm(fullPath, format)}>
            Pack
          </button>
        </div>
      </div>
    </div>
  );
}

export function HotlistDialog({
  currentPath,
  bookmarks,
  onJump,
  onAdd,
  onRemove,
  onClose,
}: {
  currentPath: string;
  bookmarks: Bookmark[];
  onJump(path: string): void;
  onAdd(name: string, path: string): void;
  onRemove(id: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState(basenameOf(currentPath));
  useEscape(onClose);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-md" role="dialog" aria-label="Directory Hotlist">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Ctrl+D</span>
            <h2 className="modal-title">Directory Hotlist</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="hotlist-add">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Bookmark label"
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && !currentPath.startsWith("search://")) onAdd(name, currentPath);
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={currentPath.startsWith("search://")}
              onClick={() => onAdd(name, currentPath)}
            >
              Add current folder
            </button>
          </div>

          <div className="hotlist-list">
            {bookmarks.length === 0 && <div className="pane-empty">No bookmarks yet. Add the current folder above.</div>}
            {bookmarks.map((bm) => (
              <div key={bm.id} className="hotlist-row">
                <button
                  type="button"
                  className="hotlist-jump"
                  onClick={() => {
                    onJump(bm.path);
                    onClose();
                  }}
                >
                  <span className="hotlist-name">{bm.name}</span>
                  <span className="hotlist-path mono">{bm.path}</span>
                </button>
                <button type="button" className="icon-btn" aria-label={`Remove ${bm.name}`} onClick={() => onRemove(bm.id)}>
                  <CloseIcon />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function PropertiesDialog({
  path,
  onClose,
  onChanged,
  onToast,
}: {
  path: string;
  onClose(): void;
  onChanged(): void;
  onToast(text: string, failed?: boolean): void;
}) {
  const [props, setProps] = useState<EntryProperties | null>(null);
  const [octal, setOctal] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  useEffect(() => {
    let active = true;
    sendAction<EntryProperties>({ kind: "properties", path, computeDirSize: true })
      .then((res) => {
        if (!active) return;
        setProps(res);
        setOctal(res.octalMode);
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
  }, [path]);

  const applyChmod = async () => {
    if (!/^[0-7]{3}$/.test(octal.trim())) {
      onToast("Permissions must be 3 octal digits (e.g. 644 or 755).", true);
      return;
    }
    try {
      await sendAction({ kind: "chmod", path, mode: parseInt(octal.trim(), 8) });
      onToast(`Updated permissions to ${octal.trim()}`);
      onChanged();
      onClose();
    } catch (err) {
      onToast(failureText(err), true);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-md" role="dialog" aria-label="Properties">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Alt+Enter</span>
            <h2 className="modal-title">{props?.name ?? basenameOf(path)}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          {loading && <div className="pane-empty">Calculating…</div>}
          {error && <div className="pane-error">{error}</div>}
          {props && (
            <dl className="props-grid">
              <dt>Path</dt>
              <dd className="mono">{props.path}</dd>
              <dt>Type</dt>
              <dd>{props.isSymlink ? `Symlink → ${props.symlinkTarget ?? "?"}` : props.isDir ? "Folder" : "File"}</dd>
              <dt>Size</dt>
              <dd>
                {formatSize(props.size)} ({props.size.toLocaleString()} bytes)
                {props.isDir && props.dirFileCount !== undefined && (
                  <> · {props.dirFileCount} files, {props.dirFolderCount} subfolders</>
                )}
              </dd>
              <dt>Modified</dt>
              <dd>{formatDate(props.mtimeMs)}</dd>
              <dt>Permissions</dt>
              <dd className="chmod-row">
                <code className="mono">{props.modeString}</code>
                <input
                  type="text"
                  className="octal-input mono"
                  value={octal}
                  maxLength={3}
                  onChange={(e) => setOctal(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") void applyChmod();
                  }}
                />
                <button type="button" className="btn btn-xs" onClick={() => void applyChmod()}>
                  Apply chmod
                </button>
              </dd>
            </dl>
          )}
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            onClick={() => {
              void navigator.clipboard.writeText(path).then(() => onToast("Copied path"));
            }}
          >
            Copy path
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void sendAction({ kind: "open-external", path, how: "reveal" }).catch((err) => onToast(failureText(err), true))}
          >
            Reveal in OS
          </button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function AskAgentDialog({
  paths,
  onPrompt,
  onStartConversation,
  onClose,
}: {
  paths: string[];
  onPrompt(text: string): void;
  onStartConversation(text: string): void;
  onClose(): void;
}) {
  const [question, setQuestion] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEscape(onClose);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const buildMessage = () => {
    const fileList = paths.map((p) => `- ${p}`).join("\n");
    const prompt = question.trim() || "Please review these files.";
    return `${prompt}\n\nFiles:\n${fileList}`;
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-md" role="dialog" aria-label="Ask agent about selected files">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Mirador</span>
            <h2 className="modal-title">Ask agent ({paths.length} file{paths.length === 1 ? "" : "s"})</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <ul className="path-preview-list">
            {paths.slice(0, 6).map((p) => (
              <li key={p} className="mono">
                {p}
              </li>
            ))}
            {paths.length > 6 && <li>…and {paths.length - 6} more</li>}
          </ul>
          <label className="field" style={{ marginTop: 10 }}>
            <span>What should the agent do?</span>
            <textarea
              ref={inputRef}
              rows={3}
              value={question}
              placeholder="e.g. Compare these two files and explain the differences"
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  onPrompt(buildMessage());
                  onClose();
                }
              }}
            />
          </label>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <div className="spacer" />
          <button
            type="button"
            className="btn"
            onClick={() => {
              onStartConversation(buildMessage());
              onClose();
            }}
          >
            New conversation
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onPrompt(buildMessage());
              onClose();
            }}
          >
            Send to current chat
          </button>
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Tab", "Switch active pane"],
  ["↑ / ↓ / Home / End", "Move cursor"],
  ["Enter", "Open folder, enter archive, or view file"],
  ["Backspace", "Parent folder (or exit archive)"],
  ["Space / Insert", "Toggle selection (Space on folder calculates size)"],
  ["+ / - / *", "Select by pattern / Unselect by pattern / Invert selection"],
  ["Ctrl/Cmd+A", "Select all entries"],
  ["F2 or Shift+F6", "Rename item in place"],
  ["F3", "Quick view (text, Markdown, image, hex)"],
  ["F4 / Shift+F4", "Edit file / Create new file"],
  ["F5 / F6", "Copy / Move to opposite pane"],
  ["F7", "Create new folder"],
  ["F8 / Shift+F8", "Move to Trash (with Undo) / Permanent delete"],
  ["Alt+F5 / Alt+F9", "Pack to archive / Unpack archive"],
  ["Alt+F7", "Recursive file & content search (with Feed to listbox)"],
  ["Ctrl+M", "Multi-Rename Tool"],
  ["Shift+F2", "Compare left & right directories"],
  ["Ctrl+U / Alt+=", "Swap panes / Mirror active folder to opposite pane"],
  ["Ctrl+T / Ctrl+W", "New folder tab / Close folder tab"],
  ["Ctrl+D", "Directory Hotlist (bookmarks)"],
  ["Ctrl+H", "Toggle hidden files"],
  ["Ctrl+L", "Edit path bar directly"],
  ["Type letters", "Quick search (jump to matching file/folder; ↑/↓ cycle, Esc close)"],
  ["/ or Ctrl+S", "Quick filter current pane"],
  ["Ctrl+R", "Refresh both panes"],
  ["Alt+Enter", "Properties & permissions (chmod)"],
];

export function HelpDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-md" role="dialog" aria-label="Keyboard shortcuts">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">F1</span>
            <h2 className="modal-title">Commander shortcuts</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="shortcut-grid">
            {SHORTCUTS.map(([keys, desc]) => (
              <div key={keys} className="shortcut-row">
                <kbd>{keys}</kbd>
                <span>{desc}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
