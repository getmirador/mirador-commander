import { useEffect, useState } from "react";
import {
  DEFAULT_MULTI_RENAME,
  type CaseTransform,
  type MultiRenameApplyResult,
  type MultiRenameConfig,
  type MultiRenamePreviewRow,
} from "../commander/model.ts";
import { failureText, sendAction } from "./bridge.ts";
import { CloseIcon } from "./icons.tsx";

interface MultiRenameModalProps {
  paths: string[];
  onClose(): void;
  onApplied(result: MultiRenameApplyResult): void;
}

export function MultiRenameModal({ paths, onClose, onApplied }: MultiRenameModalProps) {
  const [config, setConfig] = useState<MultiRenameConfig>({ ...DEFAULT_MULTI_RENAME });
  const [rows, setRows] = useState<MultiRenamePreviewRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let active = true;
    setError(null);
    sendAction<MultiRenamePreviewRow[]>({ kind: "multi-rename-preview", paths, config })
      .then((res) => {
        if (active) setRows(res);
      })
      .catch((err) => {
        if (active) setError(failureText(err));
      });
    return () => {
      active = false;
    };
  }, [paths, config]);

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

  const hasConflict = rows.some((r) => r.conflict !== null);
  const changedCount = rows.filter((r) => r.changed).length;

  const insertToken = (token: string) => {
    setConfig((prev) => ({ ...prev, nameMask: prev.nameMask + token }));
  };

  const apply = async () => {
    if (applying || hasConflict || changedCount === 0) return;
    setApplying(true);
    setError(null);
    try {
      const result = await sendAction<MultiRenameApplyResult>({ kind: "multi-rename-apply", paths, config });
      onApplied(result);
      onClose();
    } catch (err) {
      setError(failureText(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide modal-rename" role="dialog" aria-label="Multi-Rename Tool">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-badge">Ctrl+M</span>
            <h2 className="modal-title">Multi-Rename Tool ({paths.length} item{paths.length === 1 ? "" : "s"})</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body rename-body">
          <div className="rename-controls">
            <div className="rename-group">
              <label className="field">
                <span>File name mask</span>
                <input
                  type="text"
                  value={config.nameMask}
                  onChange={(e) => setConfig({ ...config, nameMask: e.target.value })}
                />
              </label>
              <div className="token-bar">
                <button type="button" className="btn btn-xs" onClick={() => insertToken("[N]")}>[N] Name</button>
                <button type="button" className="btn btn-xs" onClick={() => insertToken("[N1-5]")}>[N1-5] Slice</button>
                <button type="button" className="btn btn-xs" onClick={() => insertToken("[C]")}>[C] Counter</button>
                <button type="button" className="btn btn-xs" onClick={() => insertToken("[P]")}>[P] Parent</button>
                <button type="button" className="btn btn-xs" onClick={() => insertToken("[Y]-[M]-[D]")}>[Y]-[M]-[D]</button>
              </div>
            </div>

            <div className="rename-group-row">
              <label className="field">
                <span>Extension</span>
                <input
                  type="text"
                  value={config.extMask}
                  onChange={(e) => setConfig({ ...config, extMask: e.target.value })}
                />
              </label>
              <label className="field">
                <span>Case</span>
                <select
                  value={config.caseTransform}
                  onChange={(e) => setConfig({ ...config, caseTransform: e.target.value as CaseTransform })}
                >
                  <option value="none">Unchanged</option>
                  <option value="lower">lowercase</option>
                  <option value="upper">UPPERCASE</option>
                  <option value="title">Title Case</option>
                  <option value="first">First letter uppercase</option>
                </select>
              </label>
              <label className="field field-sm">
                <span>Start</span>
                <input
                  type="number"
                  value={config.counterStart}
                  onChange={(e) => setConfig({ ...config, counterStart: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="field field-sm">
                <span>Step</span>
                <input
                  type="number"
                  value={config.counterStep}
                  onChange={(e) => setConfig({ ...config, counterStep: Number(e.target.value) || 1 })}
                />
              </label>
              <label className="field field-sm">
                <span>Digits</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={config.counterDigits}
                  onChange={(e) => setConfig({ ...config, counterDigits: Math.max(1, Number(e.target.value) || 1) })}
                />
              </label>
            </div>

            <div className="rename-group-row">
              <label className="field">
                <span>Search for</span>
                <input
                  type="text"
                  value={config.search}
                  onChange={(e) => setConfig({ ...config, search: e.target.value })}
                  placeholder="Text or pattern"
                />
              </label>
              <label className="field">
                <span>Replace with</span>
                <input
                  type="text"
                  value={config.replace}
                  onChange={(e) => setConfig({ ...config, replace: e.target.value })}
                  placeholder="Replacement"
                />
              </label>
              <div className="check-stack">
                <label className="check">
                  <input type="checkbox" checked={config.regex} onChange={(e) => setConfig({ ...config, regex: e.target.checked })} />
                  RegEx
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={config.caseSensitive}
                    onChange={(e) => setConfig({ ...config, caseSensitive: e.target.checked })}
                  />
                  Case
                </label>
              </div>
            </div>
          </div>

          {error && <div className="pane-error">{error}</div>}

          <div className="rename-table-wrap">
            <table className="rename-table">
              <thead>
                <tr>
                  <th>Old name</th>
                  <th>New name</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.path} className={row.conflict ? "row-conflict" : row.changed ? "row-changed" : ""}>
                    <td className="mono">{row.oldName}</td>
                    <td className="mono">{row.newName}</td>
                    <td>{row.conflict ? <span className="status-err">{row.conflict}</span> : row.changed ? "Will rename" : "Unchanged"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={() => setConfig({ ...DEFAULT_MULTI_RENAME })}>
            Reset
          </button>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={applying || hasConflict || changedCount === 0}
            onClick={() => void apply()}
          >
            {applying ? "Renaming…" : `Rename ${changedCount} item${changedCount === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
