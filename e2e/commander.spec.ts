import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
const pane = (page: Page, side: "left" | "right") => tab(page).locator(`.pane[data-pane="${side}"]`);
const dialog = (page: Page) => tab(page).getByRole("dialog");
const toast = (page: Page) => tab(page).locator(".toast");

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

    // Both panes should stretch to fill the full split width with no dead whitespace
    const [containerBox, leftBox, rightBox] = await Promise.all([
      tab(page).locator(".panes-container").boundingBox(),
      pane(page, "left").boundingBox(),
      pane(page, "right").boundingBox(),
    ]);
    expect(containerBox && leftBox && rightBox).toBeTruthy();
    expect(leftBox!.width + rightBox!.width).toBeGreaterThan(containerBox!.width - 12);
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

    // F4 Edit docs/notes.txt and save
    await pane(page, "right").locator('[data-entry-name="notes.txt"]').click();
    await tab(page).locator(".fkey-bar").getByRole("button", { name: /Edit/ }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByLabel("File editor").fill("Updated from Commander F4!\n");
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

  await test.step("searches recursively by content (Alt+F7) and feeds results to a virtual listbox tab", async () => {
    await tab(page).locator(".toolbar").getByRole("button", { name: "Workspace" }).click();
    await tab(page).locator(".toolbar").getByRole("button", { name: "Search" }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByPlaceholder("Optional content match").fill("found-me");
    await dialog(page).getByRole("button", { name: "Start search" }).click();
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

  await test.step("standalone Commander window opens and shows dual panes", async () => {
    const winPage = await page.context().newPage();
    await winPage.goto(`${host.origin}/#/plugin/commander`);
    const winFrame = winPage.frameLocator(".canvas-frame iframe");
    await expect(winFrame.locator('.pane[data-pane="left"]')).toBeVisible();
    await expect(winFrame.locator('.pane[data-pane="right"]')).toBeVisible();
    await winPage.close();
  });
});
