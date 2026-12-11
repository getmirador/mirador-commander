import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type {
  CanvasHost,
  CanvasToolContext,
  PluginActivityEvent,
  PluginBackgroundContext,
  PluginWindowContext,
  WorkspaceTabContext,
} from "./mirador/api.ts";
import { isArchiveFilename } from "./commander/archives.ts";
import {
  buildHostState,
  bumpFsChangeSeq,
  getRecordedSelection,
  handleCommanderAction,
  readStoredPaneSummary,
  setPendingFocus,
  setWorkspacePanePaths,
} from "./commander/controller.ts";
import { expandPath } from "./commander/fs-ops.ts";
import type { PaneId, WorkspaceSummary } from "./commander/model.ts";

let backgroundContext: PluginBackgroundContext | null = null;
let activityRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function openWorkspaces(): WorkspaceSummary[] {
  try {
    return (backgroundContext?.workspaces() ?? []).map(({ id, name, folder }) => ({ id, name, folder }));
  } catch {
    return [];
  }
}

function tabScope(context: WorkspaceTabContext) {
  return {
    place: "tab" as const,
    scopeId: context.workspace.id,
    workspace: context.workspace,
    workspaces: openWorkspaces(),
    storage: context.storage,
    sharedStorage: context.sharedStorage,
    onChanged: () => context.changed(),
  };
}

function windowScope(context: PluginWindowContext) {
  return {
    place: "window" as const,
    scopeId: "window",
    workspace: null,
    workspaces: openWorkspaces(),
    storage: context.storage,
    sharedStorage: context.storage,
    onChanged: () => context.windowChanged(),
  };
}

function commanderStateTool(_input: unknown, context: CanvasToolContext): string {
  const recorded = getRecordedSelection(context.workspace.id);
  if (recorded) {
    const lines = [
      `Commander (${context.workspace.name}):`,
      `- Active pane: ${recorded.activePane}`,
      `- Left pane: ${recorded.leftPath}`,
      `- Right pane: ${recorded.rightPath}`,
      recorded.cursorPath ? `- Cursor: ${recorded.cursorPath}` : `- Cursor: (none)`,
    ];
    if (recorded.selectedPaths.length > 0) {
      lines.push(`- Selected (${recorded.selectedPaths.length}):`);
      for (const p of recorded.selectedPaths) lines.push(`  - ${p}`);
    } else {
      lines.push("- Selected: none");
    }
    return lines.join("\n");
  }

  // Fallback to persisted layout when the tab hasn't reported a live selection yet.
  let tabCtx: WorkspaceTabContext | null = null;
  try {
    tabCtx = backgroundContext?.inWorkspace(context.workspace.id) ?? null;
  } catch {
    tabCtx = null;
  }
  if (tabCtx) {
    const stored = readStoredPaneSummary(tabCtx.storage, context.workspace.folder);
    return [
      `Commander (${context.workspace.name}, from saved layout — tab not focused yet):`,
      `- Active pane: ${stored.activePane}`,
      `- Left pane: ${stored.leftPath}`,
      `- Right pane: ${stored.rightPath}`,
      "- Selected: none",
    ].join("\n");
  }

  return `Commander tab for ${context.workspace.name} has no recorded selection yet (open the Commander tab first). Workspace folder: ${context.workspace.folder}`;
}

interface CommanderOpenInput {
  left?: string;
  right?: string;
  active?: PaneId;
}

function resolveOpenTarget(raw: string | undefined, baseDir: string, side: string): { dirPath: string; focusPath?: string } | undefined {
  if (!raw) return undefined;
  const resolved = expandPath(raw, baseDir);
  if (!existsSync(resolved)) throw new Error(`${side} path does not exist: ${resolved}`);
  const st = statSync(resolved);
  if (st.isDirectory()) return { dirPath: resolved };
  if (isArchiveFilename(resolved)) return { dirPath: `${resolved}::` };
  return { dirPath: dirname(resolved), focusPath: resolved };
}

function commanderOpenTool(input: unknown, context: CanvasToolContext): string {
  const { left, right, active } = (input ?? {}) as CommanderOpenInput;
  if (!left && !right) {
    throw new Error("Provide at least one path in `left` or `right`.");
  }
  const leftTarget = resolveOpenTarget(left, context.workspace.folder, "Left");
  const rightTarget = resolveOpenTarget(right, context.workspace.folder, "Right");

  let tabCtx: WorkspaceTabContext | null = null;
  try {
    tabCtx = backgroundContext?.inWorkspace(context.workspace.id) ?? null;
  } catch {
    tabCtx = null;
  }
  if (!tabCtx) {
    return `Workspace ${context.workspace.name} is not active in Commander yet. Open the Commander tab and navigate to ${leftTarget?.dirPath ?? rightTarget?.dirPath}.`;
  }

  setWorkspacePanePaths(tabCtx.storage, context.workspace.folder, {
    left: leftTarget?.dirPath,
    right: rightTarget?.dirPath,
    activePane: active,
  });
  if (leftTarget?.focusPath) setPendingFocus(context.workspace.id, "left", leftTarget.focusPath);
  if (rightTarget?.focusPath) setPendingFocus(context.workspace.id, "right", rightTarget.focusPath);
  tabCtx.changed();

  const parts: string[] = [];
  if (leftTarget) parts.push(`left -> ${leftTarget.focusPath ?? leftTarget.dirPath}`);
  if (rightTarget) parts.push(`right -> ${rightTarget.focusPath ?? rightTarget.dirPath}`);
  return `Opened in Commander (${context.workspace.name}): ${parts.join(", ")}.`;
}

function scheduleFsRefresh(windowCtx?: PluginWindowContext) {
  if (activityRefreshTimer) clearTimeout(activityRefreshTimer);
  activityRefreshTimer = setTimeout(() => {
    activityRefreshTimer = null;
    try {
      for (const ws of backgroundContext?.workspaces() ?? []) {
        try {
          const ctx = backgroundContext?.inWorkspace(ws.id);
          if (ctx) {
            bumpFsChangeSeq(ws.id);
            ctx.changed();
          }
        } catch {
          // Workspace may have closed.
        }
      }
    } catch {
      // Background context unavailable.
    }
    if (windowCtx) {
      bumpFsChangeSeq("window");
      windowCtx.windowChanged();
    }
  }, 400);
}

const host: CanvasHost = {
  items: {},
  tools: {
    commander_state: {
      description: "Read the active pane, folder paths, cursor item, and selected file paths in this workspace's Commander file manager tab.",
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      onDemand: true,
      run: commanderStateTool,
    },
    commander_open: {
      description: "Open a folder, archive, or file's parent folder (with the file focused) in the left and/or right pane of this workspace's Commander file manager tab.",
      input: {
        type: "object",
        properties: {
          left: { type: "string", description: "Folder or file path for the left pane (absolute or relative to workspace)." },
          right: { type: "string", description: "Folder or file path for the right pane (absolute or relative to workspace)." },
          active: { type: "string", enum: ["left", "right"], description: "Which pane should be active." },
        },
        additionalProperties: false,
      },
      onDemand: true,
      run: commanderOpenTool,
    },
  },
  guidance: {
    summary: "Total Commander-style dual-pane file manager in a workspace tab and window; when the user refers to files selected in Commander or asks to open folders there.",
    instructions: "- commander_state: read the paths and files currently selected in the Commander tab.\n- commander_open: open folder or file paths in Commander's left and/or right panes.",
  },
  background(context) {
    backgroundContext = context;
  },
  activity(event: PluginActivityEvent, context: PluginWindowContext) {
    if (event.kind === "turn-ended" || (event.kind === "tool-ended" && !event.failed)) {
      scheduleFsRefresh(context);
    }
  },
  workspaceTab: {
    shows: () => true,
    state: (context) => buildHostState(tabScope(context)),
    action: (action, context) => handleCommanderAction(action, tabScope(context)),
  },
  window: {
    state: (context) => buildHostState(windowScope(context)),
    action: (action, context) => handleCommanderAction(action, windowScope(context)),
  },
};

export default host;
