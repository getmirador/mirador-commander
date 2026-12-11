import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { helpers, startHostWithCommander, type TestHost } from "./mirador.ts";

let host: TestHost;

test.describe.configure({ mode: "serial" });

test.skip(process.env.COMMANDER_SCREENSHOTS !== "1", "Set COMMANDER_SCREENSHOTS=1 to retake store screenshots");

test.beforeAll(async () => {
  ({ host } = await startHostWithCommander());
  // Populate realistic project files so screenshots look authentic and rich
  const p = host.projectDir;
  mkdirSync(join(p, "src", "api"), { recursive: true });
  mkdirSync(join(p, "src", "components"), { recursive: true });
  mkdirSync(join(p, "docs"), { recursive: true });
  mkdirSync(join(p, "scripts"), { recursive: true });

  writeFileSync(join(p, "package.json"), '{\n  "name": "acme-app",\n  "version": "2.4.0"\n}\n');
  writeFileSync(join(p, "src", "server.ts"), 'export function startServer(port = 4600) {\n  return Bun.serve({ port, fetch: () => new Response("ok") });\n}\n');
  writeFileSync(join(p, "src", "router.ts"), 'export interface Route { path: string; handler: () => Response }\n');
  writeFileSync(join(p, "src", "config.ts"), 'export const DEFAULT_TIMEOUT_MS = 15_000;\n');
  writeFileSync(join(p, "docs", "ARCHITECTURE.md"), `---
title: Sync Engine Architecture
owner: Platform Team
status: Stable
---

# Sync Engine Architecture

Mirador Commander previews Markdown files with syntax highlighting, tables, callouts, and an interactive outline.

> [!TIP]
> Press \`F3\` on any file to preview Markdown, rendered HTML, audio, video, images, code, or hex — or toggle **Edit** for live side-by-side editing.

## Request Pipeline

| Stage | Module | Latency |
| --- | --- | --- |
| Auth & session | \`src/server.ts\` | 0.4 ms |
| Router dispatch | \`src/router.ts\` | 0.2 ms |
| Snapshot diff | \`src/sync.ts\` | 3.1 ms |

## Code Example

\`\`\`ts
export async function syncWorkspace(root: string): Promise<number> {
  const entries = await scanDirectory(root);
  return entries.filter((item) => !item.ignored).length;
}
\`\`\`

## Keyboard Workflow

- [x] Dual-pane navigation with \`Tab\`, \`Enter\`, and \`Backspace\`
- [x] Quick View (\`Ctrl+Q\`) and Compare directories (\`Shift+F2\`)
- [x] Open any folder as a Mirador workspace (\`Ctrl+Shift+O\`)
`);
  writeFileSync(join(p, "docs", "CHANGELOG.md"), "# Changelog\n\n## 2.4.0\n- Added incremental workspace sync\n");
  writeFileSync(join(p, "docs", "release-notes-01.md"), "# Release 01\n");
  writeFileSync(join(p, "docs", "release-notes-02.md"), "# Release 02\n");
  writeFileSync(join(p, "docs", "release-notes-03.md"), "# Release 03\n");
});

test.afterAll(async () => {
  await host?.stop();
  await host?.cleanUp();
});

test("captures official plugin store screenshots", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  const { addWorkspace, createProfile, signIn } = helpers();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Claude", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Claude · opencode" });
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);

  const outDir = process.env.COMMANDER_SCREENSHOTS_DIR || join(process.cwd(), "screenshots");
  mkdirSync(outDir, { recursive: true });

  // Open standalone Commander window at 1280x800 for crisp, uncluttered screenshots
  const winPage = await page.context().newPage();
  await winPage.setViewportSize({ width: 1280, height: 800 });
  await winPage.goto(`${host.origin}/#/plugin/commander`);
  const frame = winPage.frameLocator(".canvas-frame iframe");
  const left = frame.locator('.pane[data-pane="left"]');
  const right = frame.locator('.pane[data-pane="right"]');

  // Navigate left pane into project/src and right pane into project/docs
  await expect(left).toBeVisible();
  await left.click();
  await frame.locator(".workspace-select").selectOption({ label: "project" });
  await expect(left.locator('[data-entry-name="src"]')).toBeVisible();
  await left.locator('[data-entry-name="src"]').dblclick();
  await expect(left.locator('[data-entry-name="server.ts"]')).toBeVisible();

  await right.click();
  await frame.locator(".workspace-select").selectOption({ label: "project" });
  await expect(right.locator('[data-entry-name="docs"]')).toBeVisible();
  await right.locator('[data-entry-name="docs"]').dblclick();
  await expect(right.locator('[data-entry-name="ARCHITECTURE.md"]')).toBeVisible();

  // Mark a couple of files in left pane so TC selection & status bar look alive
  await left.locator('[data-entry-name="server.ts"]').click({ modifiers: ["ControlOrMeta"] });
  await left.locator('[data-entry-name="router.ts"]').click({ modifiers: ["ControlOrMeta"] });
  await right.locator('[data-entry-name="ARCHITECTURE.md"]').click();
  await winPage.waitForTimeout(250);

  // 1. Dual-pane file manager
  await winPage.screenshot({ path: join(outDir, "dual-pane-commander.png") });

  // 2. Markdown viewer with Outline, Frontmatter, Callout, Table & Syntax Highlighting
  await right.locator('[data-entry-name="ARCHITECTURE.md"]').dblclick();
  await expect(frame.getByRole("dialog")).toBeVisible();
  await expect(frame.locator(".md-outline")).toBeVisible();
  await winPage.waitForTimeout(250);
  await winPage.screenshot({ path: join(outDir, "markdown-viewer.png") });

  // Close viewer
  await frame.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(frame.getByRole("dialog")).toHaveCount(0);

  // 3. Multi-Rename Tool over the dual-pane manager
  await right.locator('[data-entry-name="release-notes-01.md"]').click({ modifiers: ["ControlOrMeta"] });
  await right.locator('[data-entry-name="release-notes-02.md"]').click({ modifiers: ["ControlOrMeta"] });
  await right.locator('[data-entry-name="release-notes-03.md"]').click({ modifiers: ["ControlOrMeta"] });
  await frame.locator(".toolbar").getByRole("button", { name: "Multi-Rename" }).click();
  await expect(frame.getByRole("dialog")).toBeVisible();
  await frame.getByRole("dialog").locator("input").first().fill("v2.4_[N]");
  await winPage.waitForTimeout(250);
  await winPage.screenshot({ path: join(outDir, "multi-rename.png") });

  await winPage.close();
});
