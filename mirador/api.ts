/**
 * Mirador's canvas plugin API, version 14, as this plugin uses it: workspaceTab, window, background, tools, and view bridge.
 * Copy of the relevant interfaces from Mirador's shared/canvas-plugins.ts and shared/canvas-document.ts.
 */

export interface CanvasPluginStorage {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface PluginWorkspace {
  id: string;
  name: string;
  folder: string;
}

export type ToolCaller = "agent" | "user";

export interface CanvasToolContext {
  conversationId: string;
  workspace: PluginWorkspace;
  storage: CanvasPluginStorage;
  caller: ToolCaller;
}

export interface CanvasTool {
  description: string;
  input: Record<string, unknown>;
  run(input: unknown, context: CanvasToolContext): string | Promise<string>;
  onDemand?: boolean;
  command?: { description: string };
}

export interface PluginWindowContext {
  storage: CanvasPluginStorage;
  windowChanged(): void;
}

export interface PluginWindow<State = unknown> {
  state(context: PluginWindowContext): State | Promise<State>;
  action?(action: unknown, context: PluginWindowContext): unknown;
}

export interface WorkspaceTabContext {
  workspace: PluginWorkspace;
  storage: CanvasPluginStorage;
  sharedStorage: CanvasPluginStorage;
  changed(): void;
}

export interface WorkspaceTab<State = unknown> {
  shows?(context: WorkspaceTabContext): boolean | Promise<boolean>;
  state(context: WorkspaceTabContext): State | Promise<State>;
  action?(action: unknown, context: WorkspaceTabContext): unknown;
}

export interface PluginBackgroundContext {
  workspaces(): PluginWorkspace[];
  inWorkspace(workspaceId: string): WorkspaceTabContext;
  storage: CanvasPluginStorage;
}

export interface PluginActivityEvent {
  kind: "user-message" | "turn-started" | "turn-ended" | "tool-started" | "tool-ended";
  conversationId: string;
  conversationTitle: string;
  sessionId: string | null;
  at: number;
  ended?: "finished" | "stopped" | "failed";
  toolCallId?: string;
  toolKind?: string | null;
  failed?: boolean;
}

export interface CanvasHost {
  items: Record<string, never>;
  tools: Record<string, CanvasTool>;
  guidance?: {
    instructions?: string;
    often?: string;
    summary?: string;
  };
  window?: PluginWindow;
  workspaceTab?: WorkspaceTab;
  background?(context: PluginBackgroundContext): void | Promise<void>;
  activity?(event: PluginActivityEvent, context: PluginWindowContext): void | Promise<void>;
}

/** `window.mirador` in the view's frame. */
export interface PluginViewBridge<State = unknown> {
  place: "canvas" | "window" | "tab";
  onState(listener: (state: State) => void): () => void;
  send(action: unknown): Promise<unknown>;
  prompt(text: string): Promise<void>;
  startConversation(text: string): Promise<void>;
  addToComposer(text: string): Promise<void>;
  openWorkspace?(path: string): Promise<void>;
  startFileDrag?(paths: readonly string[]): void;
  openLink(url: string): void;
  setFullscreen?(on: boolean): void;
}
