import { useEffect, useRef, useState } from "react";
import type { ArchiveFormat, Bookmark, ConflictItem, ConflictPolicy, EntryProperties } from "../commander/model.ts";
import { basenameOf, failureText, formatDate, formatSize, sendAction } from "./bridge.ts";
import { CloseIcon } from "./icons.tsx";
import { Modal } from "./Modal.tsx";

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
  onConfirm(value: string): void | Promise<void>;
  onClose(): void;
}) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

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

  const submit = async () => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onConfirm(trimmed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="sm"
      ariaLabel={title}
      badge={badge}
      title={title}
      onRequestClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!value.trim() || busy} onClick={() => void submit()}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{label}</span>
        <input
          ref={inputRef}
          type="text"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
      </label>
      {hint && <p className="field-hint">{hint}</p>}
    </Modal>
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
  onResolve(policy: Exclude<ConflictPolicy, "ask">): void | Promise<void>;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const first = conflicts[0]!;
  const mergesFolders = operation === "copy" && conflicts.some(({ sourceIsDir, targetIsDir }) => sourceIsDir && targetIsDir);

  const resolveWith = async (policy: Exclude<ConflictPolicy, "ask">) => {
    if (busy) return;
    setBusy(true);
    try {
      await onResolve(policy);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="md"
      ariaLabel="File already exists"
      badge="Conflict"
      title={conflicts.length === 1 ? "Target already exists" : `${conflicts.length} items already exist`}
      onRequestClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <div className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={() => void resolveWith("skip")}>
            Skip{conflicts.length > 1 ? " all" : ""}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void resolveWith("rename")}>
            Auto-rename
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void resolveWith("overwrite")}>
            Overwrite{conflicts.length > 1 ? " all" : ""}
          </button>
        </>
      }
    >
      <p className="dialog-lead">
        While {operation === "copy" ? "copying" : "moving"} to <code className="mono">{first.target}</code>:
      </p>
      <div className="conflict-compare">
        <div className="conflict-card">
          <div className="conflict-label">Source</div>
          <div className="mono">{basenameOf(first.source)}</div>
          <div className="conflict-meta">
            {first.sourceIsDir ? "Folder" : formatSize(first.sourceSize)} · {formatDate(first.sourceMtimeMs)}
          </div>
        </div>
        <div className="conflict-card">
          <div className="conflict-label">Existing target</div>
          <div className="mono">{basenameOf(first.target)}</div>
          <div className="conflict-meta">
            {first.targetIsDir ? "Folder" : formatSize(first.targetSize)} · {formatDate(first.targetMtimeMs)}
          </div>
        </div>
      </div>
      {conflicts.length > 1 && (
        <ul className="path-preview-list" style={{ marginTop: 10 }}>
          {conflicts.slice(1, 6).map((c) => (
            <li key={c.target} className="mono">
              {basenameOf(c.target)}
            </li>
          ))}
          {conflicts.length > 6 && <li>…and {conflicts.length - 6} more</li>}
        </ul>
      )}
      <p className="field-hint">
        {mergesFolders ? "Overwrite merges folders of the same name: the files it replaces in them don't go to the Trash." : "What you overwrite goes to the Trash."}
      </p>
    </Modal>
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
  onConfirm(permanent: boolean): void | Promise<void>;
  onClose(): void;
}) {
  const [permanently, setPermanently] = useState(permanent);
  const [busy, setBusy] = useState(false);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Focus Cancel on irreversible permanent deletes so stray Enter keypresses can't destroy files.
    if (permanent) cancelBtnRef.current?.focus();
    else confirmBtnRef.current?.focus();
  }, [permanent]);

  const runConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(permanently);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="sm"
      ariaLabel={permanently ? "Delete permanently" : "Move to Trash"}
      badge={permanently ? "Shift+F8" : "F8"}
      badgeDanger={permanently}
      title={permanently ? "Delete permanently" : "Move to Trash"}
      onRequestClose={onClose}
      footer={
        <>
          <button ref={cancelBtnRef} type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button ref={confirmBtnRef} type="button" className="btn btn-danger" disabled={busy} onClick={() => void runConfirm()}>
            {busy ? "Deleting…" : permanently ? "Delete permanently" : "Move to Trash"}
          </button>
        </>
      }
    >
      <p className="dialog-lead">
        {permanently ? "Permanently delete" : "Move to Trash"}{" "}
        <strong>{paths.length === 1 ? basenameOf(paths[0]!) : `${paths.length} items`}</strong>?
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
        <input type="checkbox" checked={permanently} disabled={busy} onChange={(e) => setPermanently(e.target.checked)} />
        Delete permanently (skip Trash — cannot undo)
      </label>
    </Modal>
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
  onConfirm(destArchivePath: string, format: ArchiveFormat): void | Promise<void>;
  onClose(): void;
}) {
  const defaultBase = sources.length === 1 ? basenameOf(sources[0]!).replace(/\.[^.]+$/, "") : "archive";
  const [format, setFormat] = useState<ArchiveFormat>("zip");
  const [archiveName, setArchiveName] = useState(`${defaultBase}.zip`);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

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

  const submit = async () => {
    if (!archiveName.trim() || busy) return;
    setBusy(true);
    try {
      await onConfirm(fullPath, format);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="sm"
      ariaLabel="Pack files"
      badge="Alt+F5"
      title={`Pack ${sources.length} item${sources.length === 1 ? "" : "s"}`}
      onRequestClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!archiveName.trim() || busy} onClick={() => void submit()}>
            {busy ? "Packing…" : "Pack"}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Archive name (in {destDir})</span>
        <input
          ref={inputRef}
          type="text"
          value={archiveName}
          disabled={busy}
          onChange={(e) => setArchiveName(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && archiveName.trim()) {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </label>
      <div className="radio-row">
        <label className="check">
          <input type="radio" name="pack-format" checked={format === "zip"} disabled={busy} onChange={() => changeFormat("zip")} />
          .zip
        </label>
        <label className="check">
          <input type="radio" name="pack-format" checked={format === "tar.gz"} disabled={busy} onChange={() => changeFormat("tar.gz")} />
          .tar.gz
        </label>
      </div>
    </Modal>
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

  return (
    <Modal size="md" ariaLabel="Directory Hotlist" badge="Ctrl+D" title="Directory Hotlist" onRequestClose={onClose}>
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
    </Modal>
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
    <Modal
      size="md"
      ariaLabel="Properties"
      badge="Alt+Enter"
      title={props?.name ?? basenameOf(path)}
      onRequestClose={onClose}
      footer={
        <>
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
            onClick={() =>
              void sendAction({ kind: "open-external", path, how: "reveal" }).catch((err) => onToast(failureText(err), true))
            }
          >
            Reveal in OS
          </button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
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
              <>
                {" "}· {props.dirFileCount} files, {props.dirFolderCount} subfolders
              </>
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
    </Modal>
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

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const buildMessage = () => {
    const fileList = paths.map((p) => `- ${p}`).join("\n");
    const prompt = question.trim() || "Please review these files.";
    return `${prompt}\n\nFiles:\n${fileList}`;
  };

  return (
    <Modal
      size="md"
      ariaLabel="Ask agent about selected files"
      badge="Mirador"
      title={`Ask agent (${paths.length} file${paths.length === 1 ? "" : "s"})`}
      onRequestClose={onClose}
      footer={
        <>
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
        </>
      }
    >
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
    </Modal>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Tab", "Switch active pane"],
  ["↑ / ↓ / Home / End", "Move cursor"],
  ["Enter", "Open folder, enter archive, or view file"],
  ["Backspace", "Parent folder (focusing exited folder) or exit archive"],
  ["Space / Insert", "Toggle selection (Space on folder calculates size)"],
  ["Alt+Shift+Enter", "Calculate sizes of all folders in active pane (Esc to stop)"],
  ["+ / - / *", "Select by pattern / Unselect by pattern / Invert selection"],
  ["Ctrl/Cmd+A", "Select all entries"],
  ["Ctrl/Cmd+Shift+C", "Copy selected path(s) to clipboard"],
  ["Ctrl/Cmd+Shift+O", "Open selected or current folder as a Mirador workspace"],
  ["F2 or Shift+F6", "Rename item in place"],
  ["F3", "View file (HTML rendered, Markdown, audio, video, image, code, hex)"],
  ["F4 / Shift+F4", "Edit file / Create new file"],
  ["F5 / F6", "Copy / Move to opposite pane"],
  ["F7", "Create new folder"],
  ["F8 / Shift+F8", "Move to Trash (with Undo) / Permanent delete"],
  ["Alt+F5 / Alt+F9", "Pack to archive / Unpack archive"],
  ["Alt+F7", "Recursive file & content search (with Feed to listbox)"],
  ["Ctrl+Q", "Toggle Quick View preview in opposite pane"],
  ["Ctrl+M", "Multi-Rename Tool"],
  ["Shift+F2", "Compare left & right directories"],
  ["Ctrl+Left / Ctrl+Right", "Open folder under cursor in opposite pane"],
  ["Ctrl+U / Alt+=", "Swap panes / Mirror active folder to opposite pane"],
  ["Ctrl+T / Ctrl+W / Ctrl+Tab", "New tab / Close tab / Cycle folder tabs"],
  ["Ctrl+D", "Directory Hotlist (bookmarks)"],
  ["Ctrl+H", "Toggle hidden files"],
  ["Ctrl+L", "Edit path bar directly"],
  ["Type letters", "Quick search (jump to matching file/folder; ↑/↓ cycle, Esc close)"],
  ["/ or Ctrl+S", "Quick filter current pane"],
  ["Ctrl+R", "Refresh both panes"],
  ["Alt+Enter", "Properties & permissions (chmod)"],
];

export function HelpDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal size="md" ariaLabel="Keyboard shortcuts" badge="F1" title="Commander shortcuts" onRequestClose={onClose}>
      <div className="shortcut-grid">
        {SHORTCUTS.map(([keys, desc]) => (
          <div key={keys} className="shortcut-row">
            <kbd>{keys}</kbd>
            <span>{desc}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
