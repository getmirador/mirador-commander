import type { CommanderHostState, PaneTabState } from "../commander/model.ts";
import { basenameOf } from "./bridge.ts";
import {
  ChatIcon,
  CompareIcon,
  DirSizeIcon,
  EyeIcon,
  HomeIcon,
  OpenWorkspaceIcon,
  QuickViewIcon,
  RefreshIcon,
  RenameIcon,
  SearchIcon,
  StarIcon,
  SwapIcon,
} from "./icons.tsx";

interface ToolbarProps {
  hostState: CommanderHostState;
  activeTab: PaneTabState;
  quickView: boolean;
  calculatingDirSizes: boolean;
  canOpenWorkspace: boolean;
  workspaceTargetPath: string | null;
  onNavigate(path: string): void;
  onOpenWorkspace(path: string): void;
  onOpenHotlist(): void;
  onSwapPanes(): void;
  onCompare(): void;
  onCalculateDirSizes(): void;
  onOpenSearch(): void;
  onMultiRename(): void;
  onToggleHidden(): void;
  onToggleQuickView(): void;
  onRefresh(): void;
  onAddToComposer(): void;
  onAskAgent(): void;
  onOpenHelp(): void;
  onReturnFocus(): void;
}

export function Toolbar({
  hostState,
  activeTab,
  quickView,
  calculatingDirSizes,
  canOpenWorkspace,
  workspaceTargetPath,
  onNavigate,
  onOpenWorkspace,
  onOpenHotlist,
  onSwapPanes,
  onCompare,
  onCalculateDirSizes,
  onOpenSearch,
  onMultiRename,
  onToggleHidden,
  onToggleQuickView,
  onRefresh,
  onAddToComposer,
  onAskAgent,
  onOpenHelp,
  onReturnFocus,
}: ToolbarProps) {
  const inWorkspaceTab = hostState.place === "tab";

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <button
          type="button"
          className="tool-btn"
          title={`Go to Home (${hostState.homeDir})`}
          aria-label="Home"
          onClick={() => {
            onNavigate(hostState.homeDir);
            onReturnFocus();
          }}
        >
          <HomeIcon />
          <span className="tool-lbl">Home</span>
        </button>
        {hostState.workspaceFolder && (
          <button
            type="button"
            className="tool-btn"
            title={`Go to workspace (${hostState.workspaceFolder})`}
            onClick={() => {
              onNavigate(hostState.workspaceFolder!);
              onReturnFocus();
            }}
          >
            <span>Workspace</span>
          </button>
        )}
        <button
          type="button"
          className="tool-btn"
          title="Go to root (/)"
          onClick={() => {
            onNavigate("/");
            onReturnFocus();
          }}
        >
          <span>/</span>
        </button>
        {hostState.workspaces.length > 0 && (
          <select
            className="workspace-select"
            aria-label="Jump to Mirador workspace"
            value=""
            onChange={(e) => {
              if (e.target.value) onNavigate(e.target.value);
              e.currentTarget.blur();
              onReturnFocus();
            }}
          >
            <option value="">Workspaces…</option>
            {hostState.workspaces.map((ws) => (
              <option key={ws.id} value={ws.folder}>
                {ws.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <button type="button" className="tool-btn" title="Directory Hotlist (Ctrl+D)" aria-label="Hotlist" onClick={onOpenHotlist}>
          <StarIcon />
          <span className="tool-lbl">Hotlist</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          title="Swap panes (Ctrl+U)"
          aria-label="Swap"
          onClick={() => {
            onSwapPanes();
            onReturnFocus();
          }}
        >
          <SwapIcon />
          <span className="tool-lbl">Swap</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          title="Compare directories (Shift+F2)"
          aria-label="Compare"
          onClick={() => {
            onCompare();
            onReturnFocus();
          }}
        >
          <CompareIcon />
          <span className="tool-lbl">Compare</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${calculatingDirSizes ? "toggled calculating" : ""}`}
          title={
            calculatingDirSizes
              ? "Stop calculating folder sizes (Alt+Shift+Enter or Esc)"
              : "Calculate folder sizes in active pane (Alt+Shift+Enter)"
          }
          aria-label="Folder sizes"
          aria-busy={calculatingDirSizes}
          onClick={() => {
            onCalculateDirSizes();
            onReturnFocus();
          }}
        >
          <DirSizeIcon />
          <span className="tool-lbl">Sizes</span>
        </button>
        <button type="button" className="tool-btn" title="Search files (Alt+F7)" aria-label="Search" onClick={onOpenSearch}>
          <SearchIcon />
          <span className="tool-lbl">Search</span>
        </button>
        <button type="button" className="tool-btn" title="Multi-Rename Tool (Ctrl+M)" aria-label="Multi-Rename" onClick={onMultiRename}>
          <RenameIcon />
          <span className="tool-lbl">Multi-Rename</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${quickView ? "toggled" : ""}`}
          title="Quick View preview in opposite pane (Ctrl+Q)"
          aria-label="Quick View"
          onClick={() => {
            onToggleQuickView();
            onReturnFocus();
          }}
        >
          <QuickViewIcon />
          <span className="tool-lbl">Quick View</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${activeTab.showHidden ? "toggled" : ""}`}
          title="Toggle hidden files (Ctrl+H)"
          aria-label="Hidden"
          onClick={() => {
            onToggleHidden();
            onReturnFocus();
          }}
        >
          <EyeIcon />
          <span className="tool-lbl">Hidden</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          title="Refresh both panes (Ctrl+R)"
          aria-label="Refresh"
          onClick={() => {
            onRefresh();
            onReturnFocus();
          }}
        >
          <RefreshIcon />
        </button>
      </div>

      <div className="spacer" />

      {canOpenWorkspace && (
        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn"
            disabled={!workspaceTargetPath}
            title={
              workspaceTargetPath
                ? `Open "${basenameOf(workspaceTargetPath)}" as Mirador workspace (Ctrl+Shift+O)`
                : "Open folder as Mirador workspace (Ctrl+Shift+O)"
            }
            aria-label="Open as workspace"
            onClick={() => {
              if (workspaceTargetPath) onOpenWorkspace(workspaceTargetPath);
              onReturnFocus();
            }}
          >
            <OpenWorkspaceIcon />
            <span className="tool-lbl">Open workspace</span>
          </button>
        </div>
      )}

      {inWorkspaceTab && (
        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn accent-btn"
            title="Add selected file paths to chat composer"
            onClick={() => {
              onAddToComposer();
              onReturnFocus();
            }}
          >
            <ChatIcon />
            <span>To composer</span>
          </button>
          <button type="button" className="tool-btn accent-btn" title="Ask Mirador agent about selected files" onClick={onAskAgent}>
            <span>Ask agent</span>
          </button>
        </div>
      )}

      <div className="toolbar-group">
        <button type="button" className="tool-btn" title="Keyboard shortcuts (F1 or ?)" aria-label="Shortcuts" onClick={onOpenHelp}>
          <span>?</span>
        </button>
      </div>
    </header>
  );
}
