import type { CommanderHostState, PaneTabState } from "../commander/model.ts";
import {
  ChatIcon,
  CompareIcon,
  EyeIcon,
  FullscreenIcon,
  HomeIcon,
  QuickViewIcon,
  RefreshIcon,
  SearchIcon,
  StarIcon,
  SwapIcon,
} from "./icons.tsx";

interface ToolbarProps {
  hostState: CommanderHostState;
  activeTab: PaneTabState;
  quickView: boolean;
  fullscreen: boolean;
  onNavigate(path: string): void;
  onOpenHotlist(): void;
  onSwapPanes(): void;
  onCompare(): void;
  onOpenSearch(): void;
  onMultiRename(): void;
  onToggleHidden(): void;
  onToggleQuickView(): void;
  onRefresh(): void;
  onAddToComposer(): void;
  onAskAgent(): void;
  onToggleFullscreen(): void;
  onOpenHelp(): void;
  onReturnFocus(): void;
}

export function Toolbar({
  hostState,
  activeTab,
  quickView,
  fullscreen,
  onNavigate,
  onOpenHotlist,
  onSwapPanes,
  onCompare,
  onOpenSearch,
  onMultiRename,
  onToggleHidden,
  onToggleQuickView,
  onRefresh,
  onAddToComposer,
  onAskAgent,
  onToggleFullscreen,
  onOpenHelp,
  onReturnFocus,
}: ToolbarProps) {
  const inWorkspaceTab = hostState.place === "tab";
  const canFullscreen = inWorkspaceTab && typeof window.mirador.setFullscreen === "function";

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <button
          type="button"
          className="tool-btn"
          title={`Go to Home (${hostState.homeDir})`}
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
        <button type="button" className="tool-btn" title="Directory Hotlist (Ctrl+D)" onClick={onOpenHotlist}>
          <StarIcon />
          <span className="tool-lbl">Hotlist</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          title="Swap panes (Ctrl+U)"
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
          onClick={() => {
            onCompare();
            onReturnFocus();
          }}
        >
          <CompareIcon />
          <span className="tool-lbl">Compare</span>
        </button>
        <button type="button" className="tool-btn" title="Search files (Alt+F7)" aria-label="Search" onClick={onOpenSearch}>
          <SearchIcon />
          <span className="tool-lbl">Search</span>
        </button>
        <button type="button" className="tool-btn" title="Multi-Rename Tool (Ctrl+M)" onClick={onMultiRename}>
          <span>Multi-Rename</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${quickView ? "toggled" : ""}`}
          title="Quick View preview in opposite pane (Ctrl+Q)"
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
        {canFullscreen && (
          <button
            type="button"
            className={`tool-btn ${fullscreen ? "toggled" : ""}`}
            title={fullscreen ? "Exit fullscreen" : "Expand Commander fullscreen"}
            aria-label={fullscreen ? "Exit fullscreen" : "Expand fullscreen"}
            onClick={() => {
              onToggleFullscreen();
              onReturnFocus();
            }}
          >
            <FullscreenIcon />
          </button>
        )}
        <button type="button" className="tool-btn" title="Keyboard shortcuts (F1 or ?)" aria-label="Shortcuts" onClick={onOpenHelp}>
          <span>?</span>
        </button>
      </div>
    </header>
  );
}
