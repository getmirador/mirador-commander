import type { CommanderAction, CommanderHostState } from "../commander/model.ts";
import type { PluginViewBridge } from "../mirador/api.ts";

declare global {
  interface Window {
    mirador: PluginViewBridge<CommanderHostState>;
  }
}

export function sendAction<T = unknown>(action: CommanderAction): Promise<T> {
  return window.mirador.send(action) as Promise<T>;
}

export function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

export function formatDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface Crumb {
  label: string;
  path: string;
  isArchive?: boolean;
}

export function buildBreadcrumbs(fullPath: string): Crumb[] {
  if (fullPath.startsWith("search://")) {
    return [{ label: "Search results", path: fullPath }];
  }
  const archiveIdx = fullPath.indexOf("::");
  if (archiveIdx !== -1) {
    const archivePath = fullPath.slice(0, archiveIdx);
    const inner = fullPath.slice(archiveIdx + 2);
    const baseCrumbs = buildBreadcrumbs(archivePath);
    const last = baseCrumbs[baseCrumbs.length - 1];
    if (last) {
      last.path = `${archivePath}::`;
      last.isArchive = true;
    }
    if (!inner) return baseCrumbs;
    const parts = inner.split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      baseCrumbs.push({ label: part, path: `${archivePath}::${acc}`, isArchive: true });
    }
    return baseCrumbs;
  }

  if (fullPath === "/") return [{ label: "/", path: "/" }];
  const parts = fullPath.split("/").filter(Boolean);
  const crumbs: Crumb[] = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export function basenameOf(fullPath: string): string {
  if (fullPath.startsWith("search://")) return "Search";
  const sepIdx = fullPath.indexOf("::");
  if (sepIdx !== -1) {
    const archivePath = fullPath.slice(0, sepIdx);
    const inner = fullPath.slice(sepIdx + 2);
    if (!inner) return basenameOf(archivePath);
    const parts = inner.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? basenameOf(archivePath);
  }
  const trimmed = fullPath.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1) || "/";
}

export function parentOf(fullPath: string): string | null {
  if (fullPath.startsWith("search://")) return null;
  const sepIdx = fullPath.indexOf("::");
  if (sepIdx !== -1) {
    const archivePath = fullPath.slice(0, sepIdx);
    const inner = fullPath.slice(sepIdx + 2);
    if (!inner) return parentOf(archivePath);
    const slash = inner.lastIndexOf("/");
    return slash === -1 ? `${archivePath}::` : `${archivePath}::${inner.slice(0, slash)}`;
  }
  const trimmed = fullPath.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return null;
  const slash = trimmed.lastIndexOf("/");
  return slash <= 0 ? "/" : trimmed.slice(0, slash);
}
