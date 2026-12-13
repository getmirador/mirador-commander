import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FileEntry, PaneId, PaneTabState } from "../commander/model.ts";

export interface ContextMenuState {
  x: number;
  y: number;
  paneId: PaneId;
  entry: FileEntry | null;
}

interface ContextMenuProps {
  menu: ContextMenuState;
  activeTab: PaneTabState;
  inWorkspaceTab: boolean;
  canOpenWorkspace: boolean;
  /** Paths that batch actions (Copy/Move/Delete/Pack/Multi-Rename/Chat) will operate on. */
  targetPaths: string[];
  /** Subset of `targetPaths` that are directories. */
  targetDirPaths: string[];
  onClose(): void;
  onView(path: string): void;
  onEdit(path: string): void;
  onOpenExternal(path: string, how: "open" | "reveal"): void;
  onOpenWorkspace(path: string): void;
  onCalculateDirSizes(paths?: string[]): void;
  onUnpack(archivePath: string): void;
  onCopy(paths: string[]): void;
  onMove(paths: string[]): void;
  onRename(entry: FileEntry): void;
  onMultiRename(paths: string[]): void;
  onPack(paths: string[]): void;
  onCopyPaths(paths: string[]): void;
  onProperties(path: string): void;
  onAddToComposer(paths: string[]): void;
  onAskAgent(paths: string[]): void;
  onDelete(paths: string[]): void;
  onMkdir(): void;
  onMkfile(): void;
  onMirror(): void;
}

export function ContextMenu({
  menu,
  activeTab,
  inWorkspaceTab,
  canOpenWorkspace,
  targetPaths,
  targetDirPaths,
  onClose,
  onView,
  onEdit,
  onOpenExternal,
  onOpenWorkspace,
  onCalculateDirSizes,
  onUnpack,
  onCopy,
  onMove,
  onRename,
  onMultiRename,
  onPack,
  onCopyPaths,
  onProperties,
  onAddToComposer,
  onAskAgent,
  onDelete,
  onMkdir,
  onMkfile,
  onMirror,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(6, Math.min(menu.x, window.innerWidth - rect.width - 8));
    const top = Math.max(6, Math.min(menu.y, window.innerHeight - rect.height - 8));
    setPos({ left, top });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const dismiss = () => onClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  const entry = menu.entry;
  const countSuffix = targetPaths.length > 1 ? ` (${targetPaths.length})` : "";
  const inArchive = entry ? entry.path.includes("::") : activeTab.path.includes("::");

  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onClick={onClose}
    >
      {entry && ((entry.isDir && !inArchive && canOpenWorkspace) || targetDirPaths.length > 0) && (
        <>
          {entry.isDir && !inArchive && canOpenWorkspace && (
            <button type="button" className="context-item" onClick={() => onOpenWorkspace(entry.path)}>
              <span>Open as workspace</span>
              <span className="context-kbd">Ctrl+Shift+O</span>
            </button>
          )}
          {targetDirPaths.length > 0 && (
            <button type="button" className="context-item" onClick={() => onCalculateDirSizes(targetDirPaths)}>
              <span>
                {targetDirPaths.length > 1
                  ? `Calculate folder sizes (${targetDirPaths.length})`
                  : "Calculate folder size"}
              </span>
              <span className="context-kbd">Space</span>
            </button>
          )}
          <div className="context-sep" />
        </>
      )}
      {entry && !entry.isDir && (
        <>
          <button type="button" className="context-item" onClick={() => onView(entry.path)}>
            <span>View</span>
            <span className="context-kbd">F3</span>
          </button>
          {!inArchive && (
            <>
              <button type="button" className="context-item" onClick={() => onEdit(entry.path)}>
                <span>Edit</span>
                <span className="context-kbd">F4</span>
              </button>
              <button type="button" className="context-item" onClick={() => onOpenExternal(entry.path, "open")}>
                <span>Open in OS</span>
              </button>
            </>
          )}
        </>
      )}
      {entry && entry.isArchive && !inArchive && (
        <button type="button" className="context-item" onClick={() => onUnpack(entry.path)}>
          <span>Unpack archive…</span>
          <span className="context-kbd">Alt+F9</span>
        </button>
      )}
      {entry && inArchive && (
        <button type="button" className="context-item" onClick={() => onCopy(targetPaths)}>
          <span>Extract to other pane{countSuffix}</span>
          <span className="context-kbd">F5</span>
        </button>
      )}
      {entry && !inArchive && (
        <>
          <button type="button" className="context-item" onClick={() => onCopy(targetPaths)}>
            <span>Copy to other pane{countSuffix}</span>
            <span className="context-kbd">F5</span>
          </button>
          <button type="button" className="context-item" onClick={() => onMove(targetPaths)}>
            <span>Move to other pane{countSuffix}</span>
            <span className="context-kbd">F6</span>
          </button>
          <button type="button" className="context-item" onClick={() => onRename(entry)}>
            <span>Rename</span>
            <span className="context-kbd">F2</span>
          </button>
          <button type="button" className="context-item" onClick={() => onMultiRename(targetPaths)}>
            <span>Multi-Rename{countSuffix}…</span>
            <span className="context-kbd">Ctrl+M</span>
          </button>
          <button type="button" className="context-item" onClick={() => onPack(targetPaths)}>
            <span>Pack to archive{countSuffix}…</span>
            <span className="context-kbd">Alt+F5</span>
          </button>
          <div className="context-sep" />
          <button type="button" className="context-item" onClick={() => onCopyPaths(targetPaths)}>
            <span>Copy path{targetPaths.length > 1 ? `s (${targetPaths.length})` : ""}</span>
            <span className="context-kbd">Ctrl+Shift+C</span>
          </button>
          <button type="button" className="context-item" onClick={() => onOpenExternal(entry.path, "reveal")}>
            <span>Reveal in OS</span>
          </button>
          <button type="button" className="context-item" onClick={() => onProperties(entry.path)}>
            <span>Properties</span>
            <span className="context-kbd">Alt+Enter</span>
          </button>
          {inWorkspaceTab && (
            <>
              <div className="context-sep" />
              <button type="button" className="context-item" onClick={() => onAddToComposer(targetPaths)}>
                <span>Add path{countSuffix} to composer</span>
              </button>
              <button type="button" className="context-item" onClick={() => onAskAgent(targetPaths)}>
                <span>Ask agent{countSuffix}</span>
              </button>
            </>
          )}
          <div className="context-sep" />
          <button type="button" className="context-item danger" onClick={() => onDelete(targetPaths)}>
            <span>Move to Trash{countSuffix}</span>
            <span className="context-kbd">F8</span>
          </button>
        </>
      )}
      {!entry && (
        <>
          {!activeTab.virtualSearch && !activeTab.path.includes("::") && (
            <>
              <button type="button" className="context-item" onClick={onMkdir}>
                <span>New folder</span>
                <span className="context-kbd">F7</span>
              </button>
              <button type="button" className="context-item" onClick={onMkfile}>
                <span>New file</span>
                <span className="context-kbd">Shift+F4</span>
              </button>
              <button type="button" className="context-item" onClick={onMirror}>
                <span>Mirror folder to other pane</span>
                <span className="context-kbd">Alt+=</span>
              </button>
              <div className="context-sep" />
            </>
          )}
          <button type="button" className="context-item" onClick={() => onCalculateDirSizes()}>
            <span>Calculate all folder sizes</span>
            <span className="context-kbd">Alt+Shift+Enter</span>
          </button>
          {!activeTab.virtualSearch && !activeTab.path.includes("::") && canOpenWorkspace && (
            <>
              <div className="context-sep" />
              <button type="button" className="context-item" onClick={() => onOpenWorkspace(activeTab.path)}>
                <span>Open folder as workspace</span>
                <span className="context-kbd">Ctrl+Shift+O</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
