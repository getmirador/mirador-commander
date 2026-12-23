import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { helpers, startHostWithCommander, type TestHost } from "./mirador.ts";

let host: TestHost;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  ({ host } = await startHostWithCommander());
});

test.afterAll(async () => {
  await host?.stop();
  await host?.cleanUp();
});

const tab = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.workspace-tab iframe");
const untilCommanderPainted = (page: Page) => helpers().untilFramePainted(page, page.locator(".canvas-panel:visible .canvas-frame.workspace-tab iframe"));
const pane = (page: Page, side: "left" | "right") => tab(page).locator(`.pane[data-pane="${side}"]`);
const dialog = (page: Page) => tab(page).getByRole("dialog");
const toast = (page: Page) => tab(page).locator(".toast");

const widthOf = async (inPane: Locator, cell: string) => (await inPane.locator(cell).first().boundingBox())!.width;

async function dragColumnEdge(page: Page, inPane: Locator, column: "ext" | "size" | "date", distance: number) {
  const edge = (await inPane.locator(`.col-edge.col-${column}`).boundingBox())!;
  const x = edge.x + edge.width / 2;
  const y = edge.y + edge.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance, y, { steps: 5 });
  await page.mouse.up();
}

async function openConversation(page: Page) {
  const { addWorkspace, createProfile, signIn } = helpers();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "commander-test", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "commander-test · opencode" });
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
}

test("Total Commander dual-pane file manager works in workspace tab and standalone window", async ({ page }) => {
  await openConversation(page);

  await test.step("opens the Commander workspace tab with both panes on the workspace folder", async () => {
    await page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    await expect(pane(page, "left").locator('[data-entry-name="README.md"]')).toBeVisible();
    await expect(pane(page, "right").locator('[data-entry-name="src"]')).toBeVisible();
    await untilCommanderPainted(page);

    // Both panes should stretch to fill the full split width with no dead whitespace
    const [containerBox, leftBox, rightBox, toolbarBox] = await Promise.all([
      tab(page).locator(".panes-container").boundingBox(),
      pane(page, "left").boundingBox(),
      pane(page, "right").boundingBox(),
      tab(page).locator(".toolbar").boundingBox(),
    ]);
    expect(containerBox && leftBox && rightBox && toolbarBox).toBeTruthy();
    expect(leftBox!.width + rightBox!.width).toBeGreaterThan(containerBox!.width - 12);
    // Toolbar stays on a single clean row with all right-side actions visible (no clipping or wrapping)
    expect(toolbarBox!.height).toBeLessThan(44);
    const [askBtnBox, helpBtnBox] = await Promise.all([
      tab(page).locator(".toolbar").getByRole("button", { name: "Ask agent" }).boundingBox(),
      tab(page).locator(".toolbar").getByRole("button", { name: "Shortcuts" }).boundingBox(),
    ]);
    expect(askBtnBox && helpBtnBox).toBeTruthy();
    expect(askBtnBox!.x + askBtnBox!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width + 1);
    expect(helpBtnBox!.x + helpBtnBox!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width + 1);
  });

  await test.step("calculates folder sizes via toolbar button, Alt+Shift+Enter, and context menu, and sorts folders by size", async () => {
    const leftPane = pane(page, "left");
    await expect(leftPane.locator('[data-entry-name="docs"] .cell-size')).toHaveText("<DIR>");
    await expect(leftPane.locator('[data-entry-name="media"] .cell-size')).toHaveText("<DIR>");
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("<DIR>");

    // Toolbar button calculates all folder sizes in the active pane (docs=15 B, src=65 B, media=150 B)
    await tab(page).locator(".toolbar").getByRole("button", { name: "Folder sizes" }).click();
    await expect(toast(page)).toContainText("Calculated 3 folder sizes (230 B)");
    await expect(leftPane.locator('[data-entry-name="docs"] .cell-size')).toHaveText("15 B");
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("65 B");
    await expect(leftPane.locator('[data-entry-name="media"] .cell-size')).toHaveText("150 B");
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveAttribute("title", /2 files, 0 subfolders/);
    await expect(leftPane.locator(".pane-footer")).toContainText("532 B");

    // Sorting by Size uses the calculated folder sizes (asc: docs < src < media; desc: media > src > docs)
    await leftPane.locator(".col-hdr.col-size").click();
    await expect(leftPane.locator(".entry-row.is-dir").first()).toHaveAttribute("data-entry-name", "docs");
    const ascDirs = await leftPane.locator(".entry-row.is-dir").evaluateAll((els) => els.map((el) => el.getAttribute("data-entry-name")));
    expect(ascDirs).toEqual(["docs", "src", "media"]);

    await leftPane.locator(".col-hdr.col-size").click();
    await expect(leftPane.locator(".entry-row.is-dir").first()).toHaveAttribute("data-entry-name", "media");
    const descDirs = await leftPane.locator(".entry-row.is-dir").evaluateAll((els) => els.map((el) => el.getAttribute("data-entry-name")));
    expect(descDirs).toEqual(["media", "src", "docs"]);

    // Restore Name sort
    await leftPane.locator(".col-hdr.col-name").click();

    // Manual refresh resets cached folder sizes back to <DIR>, then Alt+Shift+Enter recalculates all
    await tab(page).locator(".toolbar").getByRole("button", { name: "Refresh" }).click();
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("<DIR>");
    await leftPane.locator('[data-entry-name="src"]').click();
    await page.keyboard.press("Alt+Shift+Enter");
    await expect(leftPane.locator('[data-entry-name="docs"] .cell-size')).toHaveText("15 B");
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("65 B");
    await expect(leftPane.locator('[data-entry-name="media"] .cell-size')).toHaveText("150 B");

    // Refresh again, then calculate a single folder via context menu
    await tab(page).locator(".toolbar").getByRole("button", { name: "Refresh" }).click();
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("<DIR>");
    await leftPane.locator('[data-entry-name="src"]').click({ button: "right" });
    await tab(page).getByRole("menu").getByRole("button", { name: /Calculate folder size/ }).click();
    await expect(leftPane.locator('[data-entry-name="src"] .cell-size')).toHaveText("65 B");
    await expect(leftPane.locator('[data-entry-name="docs"] .cell-size')).toHaveText("<DIR>");

    // Shortcuts help modal documents Alt+Shift+Enter
    await tab(page).locator(".toolbar").getByRole("button", { name: "Shortcuts" }).click();
    await expect(dialog(page)).toContainText("Alt+Shift+Enter");
    await dialog(page).getByRole("button", { name: "Close" }).click();
  });

  await test.step("resizes the columns by dragging the header edges, keeps the widths, and resets them on double-click", async () => {
    const [leftPane, rightPane] = [pane(page, "left"), pane(page, "right")];
    const [nameBefore, extBefore, sizeBefore] = await Promise.all([".col-name", ".col-ext", ".col-size"].map((column) => widthOf(leftPane, `.col-hdr${column}`)));
    const sortedNames = () => leftPane.locator(".entry-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-entry-name")));
    const namesBefore = await sortedNames();

    await dragColumnEdge(page, leftPane, "ext", -60);
    for (const resizedPane of [leftPane, rightPane]) {
      await expect.poll(() => widthOf(resizedPane, ".col-hdr.col-ext")).toBeCloseTo(extBefore! + 60, 0);
      await expect.poll(() => widthOf(resizedPane, ".entry-row .cell-ext")).toBeCloseTo(extBefore! + 60, 0);
    }
    expect(await widthOf(leftPane, ".col-hdr.col-name")).toBeCloseTo(nameBefore! - 60, 0);
    expect(await widthOf(leftPane, ".col-hdr.col-size")).toBeCloseTo(sizeBefore!, 0);
    expect(await sortedNames()).toEqual(namesBefore);

    await page.reload();
    await page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    await expect(leftPane.locator('[data-entry-name="README.md"]')).toBeVisible();
    await untilCommanderPainted(page);
    expect(await widthOf(leftPane, ".col-hdr.col-ext")).toBeCloseTo(extBefore! + 60, 0);

    await leftPane.locator(".col-edge.col-ext").dblclick();
    await expect.poll(() => widthOf(leftPane, ".col-hdr.col-ext")).toBeCloseTo(extBefore!, 0);
    await expect.poll(() => widthOf(leftPane, ".entry-row .cell-ext")).toBeCloseTo(extBefore!, 0);
  });

  await test.step("keeps the split between the panes when a pane is clicked right after dragging it", async () => {
    const leftPane = pane(page, "left");
    const widthBefore = (await leftPane.boundingBox())!.width;
    const splitter = (await tab(page).locator(".splitter").boundingBox())!;
    const rightList = (await pane(page, "right").locator(".pane-list").boundingBox())!;
    const [x, y] = [splitter.x + splitter.width / 2, splitter.y + splitter.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 80, y, { steps: 5 });
    await expect.poll(async () => (await leftPane.boundingBox())!.width).toBeCloseTo(widthBefore - 80, -1);
    const widthDragged = (await leftPane.boundingBox())!.width;
    await page.mouse.up();
    await page.mouse.click(rightList.x + rightList.width / 2, rightList.y + rightList.height - 20);
    await expect(pane(page, "right")).toHaveClass(/active/);

    await page.reload();
    await page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    await expect(leftPane.locator('[data-entry-name="README.md"]')).toBeVisible();
    await untilCommanderPainted(page);
    expect((await leftPane.boundingBox())!.width).toBeCloseTo(widthDragged, 0);

    await tab(page).locator(".splitter").dblclick();
    await expect.poll(async () => (await leftPane.boundingBox())!.width).toBeCloseTo(widthBefore, 0);
  });

  await test.step("renders HTML preview with inlined audio, plays MP3 inline, and supports Quick View (Ctrl+Q)", async () => {
    await pane(page, "left").locator('[data-entry-name="media"]').dblclick();
    await expect(pane(page, "left").locator('[data-entry-name="index.html"]')).toBeVisible();

    // Double-click index.html opens rendered HTML preview (Shadow DOM) with Open in OS + Source toggle
    await pane(page, "left").locator('[data-entry-name="index.html"]').dblclick();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator(".html-preview-host")).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Open in OS" })).toBeVisible();
    // Toggle Source view and back
    await dialog(page).getByRole("button", { name: "Source" }).click();
    await expect(dialog(page).locator(".code-pre")).toContainText("TTS Samples");
    await dialog(page).getByRole("button", { name: "Close" }).click();

    // Double-click clip.mp3 opens inline audio player instead of hex dump
    await pane(page, "left").locator('[data-entry-name="clip.mp3"]').dblclick();
    await expect(dialog(page).locator("audio.media-audio")).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close" }).click();

    // Quick View (Ctrl+Q) previews active file in the opposite pane
    await pane(page, "left").locator('[data-entry-name="index.html"]').click();
    await tab(page).locator(".toolbar").getByRole("button", { name: /Quick View/ }).click();
    await expect(tab(page).locator(".quick-view-pane")).toBeVisible();
    await expect(tab(page).locator(".quick-view-pane .html-preview-host")).toBeVisible();
    await tab(page).locator(".quick-view-pane").getByRole("button", { name: "Close Quick View" }).click();
    await expect(tab(page).locator(".quick-view-pane")).toHaveCount(0);

    // Going up focuses the exited subfolder ("media") instead of resetting to ".."
    await pane(page, "left").locator('[data-entry-name=".."]').dblclick();
    await expect(pane(page, "left").locator('[data-entry-name="media"]')).toHaveClass(/cursor/);

    // Rich Markdown viewer: frontmatter, outline, callout, code block with Copy, relative link + Back, and split live preview
    await pane(page, "left").locator('[data-entry-name="README.md"]').dblclick();
    await expect(dialog(page).locator(".md-frontmatter")).toContainText("Sample Project");
    await expect(dialog(page).locator(".md-outline")).toContainText("Architecture");
    await expect(dialog(page).locator(".md-callout-tip")).toContainText("Quick View");
    await expect(dialog(page).locator(".md-code-block .md-code-copy")).toBeVisible();
    await dialog(page).locator(".md-article a", { hasText: "notes" }).click();
    await expect(dialog(page)).toContainText("Initial notes.");
    await dialog(page).getByRole("button", { name: "Back" }).click();
    await expect(dialog(page).locator(".md-outline")).toBeVisible();
    // Switch to Edit + Split preview
    await dialog(page).getByRole("button", { name: "Edit (F4)" }).click();
    await dialog(page).getByRole("button", { name: "Split preview" }).click();
    await expect(dialog(page).locator(".editor-live-preview .md-article")).toContainText("Sample Project");
    await dialog(page).getByRole("button", { name: "Close" }).click();
  });

  await test.step("pretty-prints minified JSON in the viewer with Format, with Find and Edit on the right text", async () => {
    const minified = '{"version":4,"outputs":{"region":"eu-west-1"},"resources":[]}\n';
    const pretty = '{\n  "version": 4,\n  "outputs": {\n    "region": "eu-west-1"\n  },\n  "resources": []\n}\n';
    const codeText = () => dialog(page).locator(".code-pre").textContent();
    await pane(page, "left").locator('[data-entry-name="state.json"]').dblclick();
    await expect.poll(codeText).toBe(minified);

    await dialog(page).getByRole("button", { name: "Format" }).click();
    await expect.poll(codeText).toBe(pretty);
    await expect.poll(() => dialog(page).locator(".line-numbers").textContent()).toBe("1\n2\n3\n4\n5\n6\n7\n8");

    await dialog(page).getByRole("button", { name: "Find" }).click();
    await dialog(page).getByLabel("Find in file").fill('"region": "eu');
    await expect(dialog(page).locator(".find-mark.current")).toHaveText('"region": "eu');
    await expect(dialog(page).locator(".qs-count")).toHaveText("1/1");

    await dialog(page).getByRole("button", { name: "Format" }).click();
    await expect.poll(codeText).toBe(minified);
    await expect(dialog(page).locator(".qs-count")).toHaveText("0/0");

    await dialog(page).getByRole("button", { name: "Format" }).click();
    await dialog(page).getByRole("button", { name: "Edit (F4)" }).click();
    await expect(dialog(page).getByLabel("File editor")).toHaveValue(minified);
    await dialog(page).getByRole("button", { name: "Close" }).click();
  });

  await test.step("typing in the file list jumps to the matching folder/file (Quick Search)", async () => {
    await pane(page, "left").locator('[data-entry-name="docs"]').click();
    await page.keyboard.type("re");
    await expect(pane(page, "left").locator(".quick-search-bar")).toContainText("re");
    await expect(pane(page, "left").locator('[data-entry-name="README.md"]')).toHaveClass(/cursor/);
    await page.keyboard.press("Escape");
    await expect(pane(page, "left").locator(".quick-search-bar")).toHaveCount(0);
  });

  await test.step("navigates panes, creates a folder (F7), copies a file across panes (F5), and views/edits (F3/F4)", async () => {
    // Enter docs in right pane
    await pane(page, "right").locator('[data-entry-name="docs"]').dblclick();
    await expect(pane(page, "right").locator('[data-entry-name="notes.txt"]')).toBeVisible();

    // Enter src in left pane
    await pane(page, "left").locator('[data-entry-name="src"]').dblclick();
    await expect(pane(page, "left").locator('[data-entry-name="alpha.ts"]')).toBeVisible();

    // Switching to another conversation in the sidebar and switching back preserves both panes without resetting
    const firstConvUrl = page.url();
    await page.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(firstConvUrl);
    await page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    await expect(pane(page, "left").locator('[data-entry-name="alpha.ts"]')).toBeVisible();
    await expect(pane(page, "right").locator('[data-entry-name="notes.txt"]')).toBeVisible();
    // Click back to the first conversation in the sidebar (Commander stays open there with both panes intact)
    await page.locator("nav li").last().click();
    await expect(page).toHaveURL(firstConvUrl);
    await expect(pane(page, "left").locator('[data-entry-name="alpha.ts"]')).toBeVisible();
    await expect(pane(page, "right").locator('[data-entry-name="notes.txt"]')).toBeVisible();
    await untilCommanderPainted(page);

    // F7 create a folder in left pane (src/sub)
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Mkdir/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).locator("input").fill("sub");
    await dialog(page).getByRole("button", { name: "Create" }).click();
    await expect(pane(page, "left").locator('[data-entry-name="sub"]')).toBeVisible();
    expect(existsSync(join(host.projectDir, "src", "sub"))).toBe(true);

    // Select alpha.ts in left pane and F5 Copy to right pane (docs/)
    await pane(page, "left").locator('[data-entry-name="alpha.ts"]').click();
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Copy/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Copy" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="alpha.ts"]')).toBeVisible();
    expect(existsSync(join(host.projectDir, "docs", "alpha.ts"))).toBe(true);

    // F4 Edit docs/notes.txt: closing with unsaved edits prompts before discarding, then save works
    await pane(page, "right").locator('[data-entry-name="notes.txt"]').click();
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Edit/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByLabel("File editor").fill("Updated from Commander F4!\n");
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("unsaved changes");
    await dialog(page).getByRole("button", { name: "Keep editing" }).click();
    await dialog(page).getByRole("button", { name: /Save/ }).click();
    await expect(toast(page)).toContainText("Saved notes.txt");
    await dialog(page).getByRole("button", { name: "Close" }).click();
    expect(readFileSync(join(host.projectDir, "docs", "notes.txt"), "utf8")).toBe("Updated from Commander F4!\n");
  });

  await test.step("compares directories (Shift+F2) and runs Multi-Rename (Ctrl+M) with Undo", async () => {
    await tab(page).locator(".toolbar").getByRole("button", { name: "Compare" }).click();
    await expect(toast(page)).toContainText("Marked");
    // beta.ts is unique to src/ (left), notes.txt is unique to docs/ (right)
    await expect(pane(page, "left").locator('[data-entry-name="beta.ts"]')).toHaveClass(/marked/);
    await expect(pane(page, "right").locator('[data-entry-name="notes.txt"]')).toHaveClass(/marked/);

    // Multi-Rename marked file in right pane (notes.txt -> renamed_notes.txt) and Undo it
    await pane(page, "right").click();
    await tab(page).locator(".toolbar").getByRole("button", { name: "Multi-Rename" }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).locator("input").first().fill("renamed_[N]");
    await expect(dialog(page)).toContainText("renamed_notes.txt");
    await dialog(page).getByRole("button", { name: /Rename 1 item/ }).click();
    await expect(pane(page, "right").locator('[data-entry-name="renamed_notes.txt"]')).toBeVisible();
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="notes.txt"]')).toBeVisible();
  });

  await test.step("searches recursively by content (Alt+F7), stacks Viewer over Search, and feeds results to a virtual listbox tab", async () => {
    await tab(page).locator(".toolbar").getByRole("button", { name: "Workspace", exact: true }).click();
    await tab(page).locator(".toolbar").getByRole("button", { name: "Search" }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByPlaceholder("Optional content match").fill("found-me");
    await dialog(page).getByRole("button", { name: "Start search" }).click();
    await expect(dialog(page)).toContainText("beta.ts");

    // Clicking View stacks the viewer on top of Search without losing search results
    await dialog(page).getByRole("button", { name: "View" }).first().click();
    await expect(tab(page).getByRole("dialog")).toHaveCount(2);
    await tab(page).getByRole("dialog").last().getByRole("button", { name: "Close" }).click();
    await expect(tab(page).getByRole("dialog")).toHaveCount(1);
    await expect(dialog(page)).toContainText("beta.ts");

    await dialog(page).getByRole("button", { name: "Feed to listbox" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="beta.ts"]')).toBeVisible();
    // Close the search tab
    await pane(page, "right").locator(".pane-tab-close").last().click();
  });

  await test.step("packs a zip archive (Alt+F5) and browses inside it as a virtual folder", async () => {
    // beta.ts is still marked in the left pane from Compare, so Pack archives beta.ts -> beta.zip
    await pane(page, "left").locator('[data-entry-name="beta.ts"]').click();
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Pack/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Pack" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="beta.zip"]')).toBeVisible();

    // Double-click beta.zip to enter archive virtual folder
    await pane(page, "right").locator('[data-entry-name="beta.zip"]').dblclick();
    await expect(pane(page, "right").locator('[data-entry-name="beta.ts"]')).toBeVisible();
    await expect(pane(page, "right").locator(".footer-badges")).toContainText("Archive");

    // Go back up out of archive
    await pane(page, "right").locator('[data-entry-name=".."]').dblclick();
    await expect(pane(page, "right").locator('[data-entry-name="beta.zip"]')).toBeVisible();
  });

  await test.step("moves to Trash (F8) with Undo restore and hands selected path to Mirador composer", async () => {
    await pane(page, "right").locator('[data-entry-name="beta.zip"]').click();
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Delete/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Move to Trash" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="beta.zip"]')).toHaveCount(0);
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(pane(page, "right").locator('[data-entry-name="beta.zip"]')).toBeVisible();

    // Hand selected file path into Mirador composer
    await pane(page, "right").locator('[data-entry-name="beta.zip"]').click();
    await tab(page).locator(".toolbar").getByRole("button", { name: "To composer" }).click();
    await expect(page.getByRole("textbox", { name: /Message/ })).toContainText("beta.zip");
  });

  await test.step("opens a subfolder as a Mirador workspace from context menu and toolbar", async () => {
    // Navigate back to workspace root and right-click the `docs` subfolder
    await tab(page).locator(".toolbar").getByRole("button", { name: "Workspace", exact: true }).click();
    await expect(pane(page, "right").locator('[data-entry-name="docs"]')).toBeVisible();
    await pane(page, "right").locator('[data-entry-name="docs"]').click({ button: "right" });
    const projectConversationUrl = page.url();
    await tab(page).getByRole("menu").getByRole("button", { name: /Open as workspace/ }).click();

    // Mirador adds `docs` as a workspace in the sidebar and switches to a conversation in it
    const sidebar = page.locator(".sidebar");
    await expect(sidebar.getByText("docs", { exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(projectConversationUrl);
    await expect(page.getByRole("textbox", { name: /Message/ })).toBeVisible();

    // Open Commander in the `docs` workspace and open `src` via toolbar Open as workspace button
    await page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    await expect(pane(page, "left").locator('[data-entry-name="notes.txt"]')).toBeVisible();
    await untilCommanderPainted(page);
    await pane(page, "left").locator('[data-entry-name=".."]').dblclick();
    await expect(pane(page, "left").locator('[data-entry-name="src"]')).toBeVisible();
    await pane(page, "left").locator('[data-entry-name="src"]').click();
    await tab(page).locator(".toolbar").getByRole("button", { name: "Open as workspace" }).click();
    await expect(sidebar.getByText("src", { exact: true })).toBeVisible();
  });

  await test.step("standalone Commander window opens, shows dual panes, and exposes Open as workspace", async () => {
    const winPage = await page.context().newPage();
    await winPage.goto(`${host.origin}/#/plugin/commander`);
    const winFrame = winPage.frameLocator(".canvas-frame iframe");
    await expect(winFrame.locator('.pane[data-pane="left"]')).toBeVisible();
    await expect(winFrame.locator('.pane[data-pane="right"]')).toBeVisible();
    await expect(winFrame.locator(".toolbar").getByRole("button", { name: "Folder sizes" })).toBeVisible();
    await expect(winFrame.locator(".toolbar").getByRole("button", { name: "Open as workspace" })).toBeVisible();

    // The window is wide enough for the Date column, which resizes as well
    const leftPane = winFrame.locator('.pane[data-pane="left"]');
    await expect(leftPane.locator(".entry-row[data-entry-path] .cell-date").first()).toBeVisible();
    const cutDates = () => leftPane.locator(".cell-date").evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth).length);
    expect(await cutDates()).toBe(0);
    await helpers().untilFramePainted(winPage, winPage.locator(".canvas-frame iframe"));
    const [sizeBefore, dateBefore] = await Promise.all([".col-size", ".col-date"].map((column) => widthOf(leftPane, `.col-hdr${column}`)));
    await dragColumnEdge(winPage, leftPane, "date", 20);
    await expect.poll(() => widthOf(leftPane, ".entry-row .cell-date")).toBeCloseTo(dateBefore! - 20, 0);
    await expect.poll(() => widthOf(leftPane, ".entry-row .cell-size")).toBeCloseTo(sizeBefore! + 20, 0);

    // Resizing while a narrow window hides the Date column keeps the width it had
    await winPage.setViewportSize({ width: 700, height: 1000 });
    await expect(leftPane.locator(".col-hdr.col-date")).toBeHidden();
    const narrowExt = await widthOf(leftPane, ".col-hdr.col-ext");
    await dragColumnEdge(winPage, leftPane, "ext", -30);
    await expect.poll(() => widthOf(leftPane, ".col-hdr.col-ext")).toBeCloseTo(narrowExt + 30, 0);
    await winPage.setViewportSize({ width: 1600, height: 1000 });
    await expect.poll(() => widthOf(leftPane, ".col-hdr.col-date")).toBeCloseTo(dateBefore! - 20, 0);
    await winPage.close();
  });

  await test.step("starts a native OS file drag in Mirador Desktop for single and multi-selected rows", async () => {
    const desktopPage = await page.context().newPage();
    const sent = await helpers().actAsDesktopApp(desktopPage, { nonce: "commander-drag-nonce", items: [] });
    await desktopPage.goto(page.url());
    await desktopPage.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Commander" }).click();
    const leftPane = pane(desktopPage, "left");
    const alphaRow = leftPane.locator('[data-entry-name="alpha.ts"]');
    const betaRow = leftPane.locator('[data-entry-name="beta.ts"]');
    await expect(alphaRow).toBeVisible();
    await expect(betaRow).toBeVisible();
    await untilCommanderPainted(desktopPage);

    const alphaPath = (await alphaRow.getAttribute("data-entry-path"))!;
    const betaPath = (await betaRow.getAttribute("data-entry-path"))!;

    // Single-row dragstart cancels default HTML5 drag and triggers desktop-start-file-drag with that file's path
    const singlePrevented = await alphaRow.evaluate((el) => {
      const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(singlePrevented).toBe(true);
    await expect
      .poll(async () => (await sent()).filter((message) => message.type === "desktop-start-file-drag"))
      .toEqual([{ type: "desktop-start-file-drag", nonce: "commander-drag-nonce", paths: [alphaPath] }]);

    // Multi-select drags all marked paths together
    await alphaRow.click({ modifiers: ["Meta"] });
    await betaRow.click({ modifiers: ["Meta"] });
    await betaRow.evaluate((el) => {
      const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      el.dispatchEvent(event);
    });
    await expect
      .poll(async () => (await sent()).filter((message) => message.type === "desktop-start-file-drag").at(-1))
      .toEqual({ type: "desktop-start-file-drag", nonce: "commander-drag-nonce", paths: [alphaPath, betaPath] });

    // Standalone Commander window also exposes native drag-out in Desktop mode
    await desktopPage.goto(`${host.origin}/#/plugin/commander`);
    const winFrame = desktopPage.frameLocator(".canvas-frame iframe");
    const firstEntry = winFrame.locator('.pane[data-pane="left"] .entry-row[data-entry-path]').first();
    await expect(firstEntry).toBeVisible();
    const firstPath = (await firstEntry.getAttribute("data-entry-path"))!;
    await firstEntry.evaluate((el) => {
      const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      el.dispatchEvent(event);
    });
    await expect
      .poll(async () => (await sent()).filter((message) => message.type === "desktop-start-file-drag").at(-1))
      .toEqual({ type: "desktop-start-file-drag", nonce: "commander-drag-nonce", paths: [firstPath] });

    await desktopPage.close();
  });
});
