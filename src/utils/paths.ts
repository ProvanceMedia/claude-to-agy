import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface PlatformPaths {
  homeDir: string;
  claudeDir: string;
  claudeJsonPath: string;
  claudeDesktopConfigPath: string;
  geminiDir: string;
  agyConfigDir: string;
  agyPluginsDir: string;
  agyRulesDir: string;
  agySkillsDir: string;
  agyAgentsDir: string;
  agyHooksPath: string;
  agyMcpConfigPath: string;
  agyCliSettingsPath: string;
  agyArchiveDir: string;
  geminiMdPath: string;
  geminiSettingsPath: string;
  geminiSkillsDir: string;
  geminiCommandsDir: string;
  backupRootDir: string;
}

export function getPlatformPaths(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
  desktopConfigPath?: string;
  archiveDir?: string;
}): PlatformPaths {
  const homeDir = path.resolve(options?.homeDir ?? os.homedir());
  const platform = options?.platform ?? process.platform;

  let claudeDesktopConfigPath: string;
  if (options?.desktopConfigPath) {
    claudeDesktopConfigPath = path.resolve(options.desktopConfigPath);
  } else if (platform === "darwin") {
    claudeDesktopConfigPath = path.join(
      homeDir,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json",
    );
  } else if (platform === "win32") {
    const appData = process.env.APPDATA ?? path.join(homeDir, "AppData", "Roaming");
    claudeDesktopConfigPath = path.join(appData, "Claude", "claude_desktop_config.json");
  } else {
    claudeDesktopConfigPath = path.join(
      homeDir,
      ".config",
      "Claude",
      "claude_desktop_config.json",
    );
  }

  const geminiDir = path.join(homeDir, ".gemini");
  const agyConfigDir = path.join(geminiDir, "config");

  return {
    homeDir,
    claudeDir: path.join(homeDir, ".claude"),
    claudeJsonPath: path.join(homeDir, ".claude.json"),
    claudeDesktopConfigPath,
    geminiDir,
    agyConfigDir,
    agyPluginsDir: path.join(agyConfigDir, "plugins"),
    agyRulesDir: path.join(agyConfigDir, "rules"),
    agySkillsDir: path.join(agyConfigDir, "skills"),
    agyAgentsDir: path.join(agyConfigDir, "agents"),
    agyHooksPath: path.join(agyConfigDir, "hooks.json"),
    agyMcpConfigPath: path.join(agyConfigDir, "mcp_config.json"),
    agyCliSettingsPath: path.join(geminiDir, "antigravity-cli", "settings.json"),
    agyArchiveDir: options?.archiveDir
      ? path.resolve(options.archiveDir)
      : path.join(agyConfigDir, "claude-archive"),
    geminiMdPath: path.join(geminiDir, "GEMINI.md"),
    geminiSettingsPath: path.join(geminiDir, "settings.json"),
    geminiSkillsDir: path.join(geminiDir, "skills"),
    geminiCommandsDir: path.join(geminiDir, "commands"),
    backupRootDir: path.join(homeDir, ".claude-to-agy", "runs"),
  };
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  return slug || "item";
}

export function isTempProjectPath(p: string): boolean {
  const normalized = p.replace(/\\/g, "/");
  return (
    /(?:^|\/)(?:private\/)?tmp(?:\/|$)/i.test(normalized) ||
    /(?:^|\/)(?:private\/)?var\/folders(?:\/|$)/i.test(normalized) ||
    /AppData\/Local\/Temp(?:\/|$)/i.test(normalized) ||
    /(?:^|-)private-tmp(?:-|$)/i.test(normalized) ||
    /(?:^|-)private-var-folders(?:-|$)/i.test(normalized) ||
    /(?:^|-)tmp(?:-|$)/i.test(normalized)
  );
}

function encodeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9]/g, "-");
}

export function decodeClaudeProjectPath(
  encodedName: string,
  listDirFn: (dir: string) => string[] | null = defaultListDir,
): string | undefined {
  if (!encodedName.startsWith("-")) {
    return undefined;
  }

  const remaining = encodedName.slice(1);
  if (!remaining) {
    return path.sep;
  }

  const resolved = backtrackResolve(path.sep, remaining, listDirFn, { steps: 0 });
  return resolved ?? undefined;
}

function defaultListDir(dir: string): string[] | null {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return null;
  }
}

function backtrackResolve(
  currentDir: string,
  remaining: string,
  listDirFn: (dir: string) => string[] | null,
  budget: { steps: number },
): string | null {
  if (budget.steps > 5000) {
    return null;
  }
  budget.steps += 1;

  if (remaining.length === 0) {
    return currentDir;
  }

  const entries = listDirFn(currentDir);
  if (!entries) {
    return null;
  }

  // Try longest matching directory entries first so hyphenated names match before short prefixes
  const matches = entries
    .map((entry) => ({ entry, encoded: encodeSegment(entry) }))
    .filter(({ encoded }) => {
      if (!encoded) return false;
      if (remaining === encoded) return true;
      return remaining.startsWith(`${encoded}-`);
    })
    .sort((a, b) => b.encoded.length - a.encoded.length);

  for (const { entry, encoded } of matches) {
    const nextDir = path.join(currentDir, entry);
    if (remaining === encoded) {
      return nextDir;
    }
    const rest = remaining.slice(encoded.length + 1);
    const hit = backtrackResolve(nextDir, rest, listDirFn, budget);
    if (hit) {
      return hit;
    }
  }

  return null;
}

export function sanitizeZipEntryPath(entryPath: string): string | null {
  const normalized = entryPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || entryPath.startsWith("/") || /^[A-Za-z]:/.test(entryPath)) {
    return null;
  }
  const parts = normalized.split("/");
  if (parts.some((part) => part === ".." || part === "")) {
    // Allow trailing slash filtered out earlier, reject any '..' segment
    if (parts.includes("..")) {
      return null;
    }
  }
  return parts.filter((part) => part !== "" && part !== ".").join("/");
}
