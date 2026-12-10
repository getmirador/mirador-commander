import { existsSync } from "node:fs";
import type {
  CanvasHost,
  CanvasToolContext,
  PluginBackgroundContext,
  PluginWindowContext,
  WorkspaceTabContext,
} from "./mirador/api.ts";
import {
  buildHostState,
  getRecordedSelection,
  handleCommanderAction,
  setWorkspacePanePaths,
} from "./commander/controller.ts";
import { expandPath } from "./commander/fs-ops.ts";
import type { PaneId, WorkspaceSummary } from "./commander/model.ts";

let backgroundContext: PluginBackgroundContext | null = null;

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
  if (!recorded) {
    return `Commander tab for ${context.workspace.name} has no recorded selection yet (open the Commander tab first). Workspace folder: ${context.workspace.folder}`;
  }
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

interface CommanderOpenInput {
  left?: string;
  right?: string;
  active?: PaneId;
}

function commanderOpenTool(input: unknown, context: CanvasToolContext): string {
  const { left, right, active } = (input ?? {}) as CommanderOpenInput;
  if (!left && !right) {
    throw new Error("Provide at least one path in `left` or `right`.");
  }
  const validatePath = (raw: string | undefined, side: string) => {
    if (!raw) return undefined;
    const resolved = expandPath(raw, context.workspace.folder);
    if (!existsSync(resolved)) throw new Error(`${side} path does not exist: ${resolved}`);
    return resolved;
  };
  const leftResolved = validatePath(left, "Left");
  const rightResolved = validatePath(right, "Right");

  let tabCtx: WorkspaceTabContext | null = null;
  try {
    tabCtx = backgroundContext?.inWorkspace(context.workspace.id) ?? null;
  } catch {
    tabCtx = null;
  }
  if (!tabCtx) {
    return `Workspace ${context.workspace.name} is not active in Commander yet. Open the Commander tab and navigate to ${leftResolved ?? rightResolved}.`;
  }

  setWorkspacePanePaths(tabCtx.storage, tabCtx.sharedStorage, context.workspace.folder, {
    left: leftResolved,
    right: rightResolved,
    activePane: active,
  });
  tabCtx.changed();

  const parts: string[] = [];
  if (leftResolved) parts.push(`left -> ${leftResolved}`);
  if (rightResolved) parts.push(`right -> ${rightResolved}`);
  return `Opened in Commander (${context.workspace.name}): ${parts.join(", ")}.`;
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
      description: "Open a folder (or two folders to compare) in the left and/or right pane of this workspace's Commander file manager tab.",
      input: {
        type: "object",
        properties: {
          left: { type: "string", description: "Folder path for the left pane (absolute or relative to workspace)." },
          right: { type: "string", description: "Folder path for the right pane (absolute or relative to workspace)." },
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
    instructions: "- commander_state: read the paths and files currently selected in the Commander tab.\n- commander_open: open folder paths in Commander's left and/or right panes.",
  },
  background(context) {
    backgroundContext = context;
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
