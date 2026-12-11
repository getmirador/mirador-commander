import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_MULTI_RENAME,
  type CaseTransform,
  type MultiRenameApplyResult,
  type MultiRenameConfig,
  type MultiRenamePreviewRow,
} from "../commander/model.ts";
import { failureText, sendAction } from "./bridge.ts";
import { Modal } from "./Modal.tsx";

interface MultiRenameModalProps {
  paths: string[];
  onClose(): void;
  onApplied(result: MultiRenameApplyResult): void;
}

export function MultiRenameModal({ paths, onClose, onApplied }: MultiRenameModalProps) {
  const [orderedPaths, setOrderedPaths] = useState<string[]>(paths);
  const [config, setConfig] = useState<MultiRenameConfig>({ ...DEFAULT_MULTI_RENAME });
  const [counterStartStr, setCounterStartStr] = useState(String(DEFAULT_MULTI_RENAME.counterStart));
  const [counterStepStr, setCounterStepStr] = useState(String(DEFAULT_MULTI_RENAME.counterStep));
  const [counterDigitsStr, setCounterDigitsStr] = useState(String(DEFAULT_MULTI_RENAME.counterDigits));

  const [rows, setRows] = useState<MultiRenamePreviewRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const nameMaskRef = useRef<HTMLInputElement>(null);
  const previewSeqRef = useRef(0);

  const effectiveConfig = useMemo<MultiRenameConfig>(() => {
    const start = Number.parseInt(counterStartStr, 10);
    const step = Number.parseInt(counterStepStr, 10);
    const digits = Number.parseInt(counterDigitsStr, 10);
    return {
      ...config,
      counterStart: Number.isFinite(start) ? start : 1,
      counterStep: Number.isFinite(step) ? step : 1,
      counterDigits: Number.isFinite(digits) ? Math.min(8, Math.max(1, digits)) : 1,
    };
  }, [config, counterStartStr, counterStepStr, counterDigitsStr]);

  useEffect(() => {
    const seq = ++previewSeqRef.current;
    setError(null);
    const timer = setTimeout(() => {
      void sendAction<MultiRenamePreviewRow[]>({ kind: "multi-rename-preview", paths: orderedPaths, config: effectiveConfig })
        .then((res) => {
          if (previewSeqRef.current === seq) setRows(res);
        })
        .catch((err) => {
          if (previewSeqRef.current === seq) setError(failureText(err));
        });
    }, 100);
    return () => clearTimeout(timer);
  }, [orderedPaths, effectiveConfig]);

  const hasConflict = rows.some((r) => r.conflict !== null);
  const changedCount = rows.filter((r) => r.changed).length;

  const insertToken = (token: string) => {
    const input = nameMaskRef.current;
    if (!input) {
      setConfig((prev) => ({ ...prev, nameMask: prev.nameMask + token }));
      return;
    }
    const start = input.selectionStart ?? config.nameMask.length;
    const end = input.selectionEnd ?? config.nameMask.length;
    const nextMask = config.nameMask.slice(0, start) + token + config.nameMask.slice(end);
    setConfig((prev) => ({ ...prev, nameMask: nextMask }));
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= orderedPaths.length) return;
    setOrderedPaths((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(nextIdx, 0, item!);
      return next;
    });
  };

  const resetAll = () => {
    setConfig({ ...DEFAULT_MULTI_RENAME });
    setCounterStartStr(String(DEFAULT_MULTI_RENAME.counterStart));
    setCounterStepStr(String(DEFAULT_MULTI_RENAME.counterStep));
    setCounterDigitsStr(String(DEFAULT_MULTI_RENAME.counterDigits));
    setOrderedPaths(paths);
  };

  const apply = async () => {
    if (applying || hasConflict || changedCount === 0) return;
    setApplying(true);
    setError(null);
    try {
      const result = await sendAction<MultiRenameApplyResult>({
        kind: "multi-rename-apply",
        paths: orderedPaths,
        config: effectiveConfig,
      });
      onApplied(result);
      onClose();
    } catch (err) {
      setError(failureText(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal
      size="wide"
      className="modal-rename"
      bodyClassName="rename-body"
      ariaLabel="Multi-Rename Tool"
      badge="Ctrl+M"
      title={`Multi-Rename Tool (${orderedPaths.length} item${orderedPaths.length === 1 ? "" : "s"})`}
      onRequestClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={resetAll}>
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
        </>
      }
    >
      <div className="rename-controls">
        <div className="rename-group">
          <label className="field">
            <span>File name mask</span>
            <input
              ref={nameMaskRef}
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
            <input type="number" value={counterStartStr} onChange={(e) => setCounterStartStr(e.target.value)} />
          </label>
          <label className="field field-sm">
            <span>Step</span>
            <input type="number" value={counterStepStr} onChange={(e) => setCounterStepStr(e.target.value)} />
          </label>
          <label className="field field-sm">
            <span>Digits</span>
            <input type="number" min={1} max={8} value={counterDigitsStr} onChange={(e) => setCounterDigitsStr(e.target.value)} />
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
              {orderedPaths.length > 1 && <th style={{ width: 56 }}>Order</th>}
              <th>Old name</th>
              <th>New name</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr key={row.path} className={row.conflict ? "row-conflict" : row.changed ? "row-changed" : ""}>
                {orderedPaths.length > 1 && (
                  <td className="order-cell">
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === 0}
                      aria-label={`Move ${row.oldName} up`}
                      onClick={() => moveItem(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === rows.length - 1}
                      aria-label={`Move ${row.oldName} down`}
                      onClick={() => moveItem(idx, 1)}
                    >
                      ↓
                    </button>
                  </td>
                )}
                <td className="mono">{row.oldName}</td>
                <td className="mono">{row.newName}</td>
                <td>{row.conflict ? <span className="status-err">{row.conflict}</span> : row.changed ? "Will rename" : "Unchanged"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
