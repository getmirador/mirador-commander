import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const miradorDir = process.env.MIRADOR_DIR ?? join(import.meta.dirname, "..", "..", "visualized-claude-sessions");
const pluginDir = process.env.COMMANDER_PLUGIN_DIR ?? join(import.meta.dirname, "..");

type Helpers = typeof import("../../visualized-claude-sessions/e2e/helpers.ts");
type TestHostModule = typeof import("../../visualized-claude-sessions/e2e/test-host.ts");
export type TestHost = InstanceType<TestHostModule["TestHost"]>;

let loadedHelpers: Helpers | null = null;
export const helpers = () => {
  if (!loadedHelpers) throw new Error("Start the host first.");
  return loadedHelpers;
};

export async function startHostWithCommander() {
  const { TestHost, writeBunProgram } = (await import(join(miradorDir, "e2e", "test-host.ts"))) as TestHostModule;
  loadedHelpers = (await import(join(miradorDir, "e2e", "helpers.ts"))) as Helpers;

  const trashDir = join(process.env.TMPDIR ?? "/tmp", `commander-e2e-trash-${Date.now()}`);
  const host = new TestHost({
    fakePrograms: true,
    environment: { COMMANDER_TRASH_DIR: trashDir },
  });

  const promptsFile = join(host.root, "prompts");
  writeBunProgram(host.fakeProgramsDir, "opencode", join(miradorDir, "e2e", "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");

  mkdirSync(join(host.dataDir, "plugins"), { recursive: true });
  symlinkSync(pluginDir, join(host.dataDir, "plugins", "commander"));

  mkdirSync(join(host.projectDir, "src"), { recursive: true });
  mkdirSync(join(host.projectDir, "docs"), { recursive: true });
  mkdirSync(join(host.projectDir, "media"), { recursive: true });
  writeFileSync(
    join(host.projectDir, "README.md"),
    [
      "---",
      "title: Sample Project",
      "owner: Commander",
      "---",
      "# Sample Project",
      "",
      "Welcome to Commander. See [notes](docs/notes.txt).",
      "",
      "> [!TIP]",
      "> Press Ctrl+Q for Quick View.",
      "",
      "## Architecture",
      "",
      "```ts",
      "export const ready = true;",
      "```",
      "",
      "## Usage",
      "",
      "- [x] Dual panes",
      "",
    ].join("\n"),
  );
  writeFileSync(join(host.projectDir, "state.json"), '{"version":4,"outputs":{"region":"eu-west-1"},"resources":[]}\n');
  writeFileSync(join(host.projectDir, "src", "alpha.ts"), "export const answer = 42;\n");
  writeFileSync(join(host.projectDir, "src", "beta.ts"), "export const magicNeedle = 'found-me';\n");
  writeFileSync(join(host.projectDir, "docs", "notes.txt"), "Initial notes.\n");
  writeFileSync(join(host.projectDir, "media", "clip.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00]));
  writeFileSync(
    join(host.projectDir, "media", "index.html"),
    '<!doctype html><html><head><style>body{margin:16px}</style></head><body><h1>TTS Samples</h1><audio controls src="clip.mp3"></audio></body></html>',
  );

  await host.start();
  return { host, promptsFile, trashDir };
}
