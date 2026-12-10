import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import host from "../host.ts";
import type { CanvasPluginStorage, PluginWorkspace, WorkspaceTabContext } from "../mirador/api.ts";
import type { CommanderHostState } from "../commander/model.ts";

function memoryStorage(): CanvasPluginStorage {
  const map = new Map<string, unknown>();
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    },
  };
}

let root: string;
let wsDir: string;
let subDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-host-test-"));
  wsDir = join(root, "project");
  subDir = join(wsDir, "src");
  mkdirSync(subDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("host integration", () => {
  test("workspaceTab, window, bookmarks, and MCP tools work together", async () => {
    const wsStorage = memoryStorage();
    const sharedStorage = memoryStorage();
    let changedCalls = 0;
    const workspace: PluginWorkspace = { id: "ws-1", name: "Kite", folder: wsDir };
    const tabCtx: WorkspaceTabContext = {
      workspace,
      storage: wsStorage,
      sharedStorage,
      changed: () => {
        changedCalls++;
      },
    };

    host.background?.({
      workspaces: () => [workspace],
      inWorkspace: (id) => {
        if (id !== workspace.id) throw new Error("Not found");
        return tabCtx;
      },
      storage: sharedStorage,
    });

    const initialState = (await host.workspaceTab!.state(tabCtx)) as CommanderHostState;
    expect(initialState.place).toBe("tab");
    expect(initialState.workspaceFolder).toBe(wsDir);
    expect(initialState.panes.left.tabs[0]!.path).toBe(wsDir);

    // Bookmarks persist across tab & standalone window via sharedStorage
    await host.workspaceTab!.action!({ kind: "add-bookmark", name: "Source", path: subDir }, tabCtx);
    expect(changedCalls).toBe(1);

    const winState = (await host.window!.state({ storage: sharedStorage, windowChanged: () => {} })) as CommanderHostState;
    expect(winState.place).toBe("window");
    expect(winState.bookmarks).toHaveLength(1);
    expect(winState.bookmarks[0]!.path).toBe(subDir);
    expect(winState.workspaces).toHaveLength(1);

    // Record selection and read via commander_state MCP tool
    await host.workspaceTab!.action!(
      {
        kind: "record-selection",
        selection: {
          activePane: "left",
          leftPath: wsDir,
          rightPath: subDir,
          selectedPaths: [join(wsDir, "README.md")],
          cursorPath: join(wsDir, "README.md"),
        },
      },
      tabCtx,
    );

    const stateText = await host.tools.commander_state!.run({}, {
      conversationId: "conv-1",
      workspace,
      storage: sharedStorage,
      caller: "agent",
    });
    expect(stateText).toContain("README.md");

    // Open folder via commander_open MCP tool
    const openText = await host.tools.commander_open!.run({ right: "src", active: "right" }, {
      conversationId: "conv-1",
      workspace,
      storage: sharedStorage,
      caller: "agent",
    });
    expect(openText).toContain(subDir);
    expect(changedCalls).toBe(2);

    const updatedState = (await host.workspaceTab!.state(tabCtx)) as CommanderHostState;
    expect(updatedState.activePane).toBe("right");
    expect(updatedState.panes.right.tabs[0]!.path).toBe(subDir);

    // Saving layout updates revision, records clientId, and calls changed() so Mirador caches the new panes
    const beforeChanged = changedCalls;
    await host.workspaceTab!.action!(
      {
        kind: "save-layout",
        panes: updatedState.panes,
        activePane: "left",
        clientId: "view-abc",
      },
      tabCtx,
    );
    expect(changedCalls).toBe(beforeChanged + 1);
    const afterSave = (await host.workspaceTab!.state(tabCtx)) as CommanderHostState;
    expect(afterSave.activePane).toBe("left");
    expect(afterSave.lastSavedBy).toBe("view-abc");
    expect(afterSave.revision).toBeGreaterThan(updatedState.revision);
  });
});
