import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import host from "../host.ts";
import type { CanvasPluginStorage, PluginWorkspace, WorkspaceTabContext } from "../mirador/api.ts";
import type { CommanderHostState, CommanderPrefs } from "../commander/model.ts";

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
let sampleFile: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-host-test-"));
  wsDir = join(root, "project");
  subDir = join(wsDir, "src");
  mkdirSync(subDir, { recursive: true });
  sampleFile = join(subDir, "app.ts");
  writeFileSync(sampleFile, "export const x = 1;\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("host integration", () => {
  test("workspaceTab, window, bookmarks, layout sanitization, and MCP tools work together", async () => {
    const wsStorage = memoryStorage();
    const sharedStorage = memoryStorage();
    let changedCalls = 0;
    const workspace: PluginWorkspace = { id: `ws-${Date.now()}`, name: "Kite", folder: wsDir };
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

    // commander_state falls back to persisted layout before any live selection is recorded
    const fallbackStateText = await host.tools.commander_state!.run({}, {
      conversationId: "conv-1",
      workspace,
      storage: sharedStorage,
      caller: "agent",
    });
    expect(fallbackStateText).toContain(wsDir);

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

    // Open a file via commander_open: opens parent folder and records pendingFocus on the file
    const openText = await host.tools.commander_open!.run({ right: "src/app.ts", active: "right" }, {
      conversationId: "conv-1",
      workspace,
      storage: sharedStorage,
      caller: "agent",
    });
    expect(openText).toContain(sampleFile);
    expect(changedCalls).toBe(2);

    const updatedState = (await host.workspaceTab!.state(tabCtx)) as CommanderHostState;
    expect(updatedState.activePane).toBe("right");
    expect(updatedState.panes.right.tabs[0]!.path).toBe(subDir);
    expect(updatedState.pendingFocus?.pane).toBe("right");
    expect(updatedState.pendingFocus?.path).toBe(sampleFile);

    // Saving layout strips transient virtual search tabs from storage
    const panesWithSearch = {
      ...updatedState.panes,
      right: {
        tabs: [
          ...updatedState.panes.right.tabs,
          {
            id: "search-1",
            path: "search://123",
            title: "Search: *",
            history: ["search://123"],
            historyIndex: 0,
            sortField: "name" as const,
            sortDir: "asc" as const,
            showHidden: false,
            virtualSearch: { query: "*", rootPath: wsDir, entries: [], truncated: false },
          },
        ],
        activeTabId: "search-1",
      },
    };
    const beforeChanged = changedCalls;
    await host.workspaceTab!.action!(
      {
        kind: "save-layout",
        panes: panesWithSearch,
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
    expect(afterSave.panes.right.tabs.every((t) => !t.virtualSearch)).toBe(true);

    // Column widths and the split are saved apart, and neither save drops the other
    const saveLayout = (prefs: Partial<CommanderPrefs>) =>
      host.workspaceTab!.action!({ kind: "save-layout", panes: afterSave.panes, activePane: "left", prefs }, tabCtx);
    await saveLayout({ columnWidths: { ext: 80, size: 60 } });
    await saveLayout({ splitRatio: 0.3 });
    expect(((await host.workspaceTab!.state(tabCtx)) as CommanderHostState).prefs).toEqual({ splitRatio: 0.3, columnWidths: { ext: 80, size: 60 } });
    await saveLayout({ columnWidths: {} });
    expect(((await host.workspaceTab!.state(tabCtx)) as CommanderHostState).prefs).toEqual({ splitRatio: 0.3, columnWidths: {} });

    // dir-size and dir-size-cancel host actions
    const measured = (await host.workspaceTab!.action!({ kind: "dir-size", path: subDir }, tabCtx)) as {
      size: number;
      files: number;
      folders: number;
    };
    expect(measured).toEqual({ size: "export const x = 1;\n".length, files: 1, folders: 0 });

    const calcId = `host-cancel-${Date.now()}`;
    await host.workspaceTab!.action!({ kind: "dir-size-cancel", calcId }, tabCtx);
    const cancelled = (await host.workspaceTab!.action!({ kind: "dir-size", path: subDir, calcId }, tabCtx)) as {
      size: number;
      cancelled?: boolean;
    };
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.size).toBe(0);
  });
});
