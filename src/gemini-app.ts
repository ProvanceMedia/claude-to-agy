import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "./utils/frontmatter.js";
import { exists, readTextSafe, writeFileAtomic } from "./utils/fs.js";
import { getPlatformPaths, slugify } from "./utils/paths.js";

export const GEMINI_SAVED_INFO_URL = "https://gemini.google.com/saved-info";
export const GEMINI_BUSINESS_URL = "https://enterprise.gemini.google.com";
export const GOOGLE_ACTIVITY_CONTROLS_URL =
  "https://myactivity.google.com/activitycontrols";
export const GEMINI_ADMIN_CONSOLE_URL =
  "https://gemini.admin.google.com/configurations";

export type GeminiSyncMode = "auto" | "app" | "web" | "business";

export interface GeminiMemoryPromptResult {
  prompt: string | null;
  markdown: string | null;
  sources: string[];
}

export interface GeminiAppDetection {
  installed: boolean;
  appPath?: string;
}

export interface GeminiOpenResult {
  mode: "app" | "web" | "business";
  target: string;
}

export interface SyncGeminiOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  pluginName?: string;
  mode?: GeminiSyncMode;
  preferWeb?: boolean;
  dryRun?: boolean;
  detectAppFn?: (opts: {
    homeDir?: string;
    platform?: NodeJS.Platform;
  }) => GeminiAppDetection;
  copyFn?: (text: string, platform?: NodeJS.Platform) => boolean;
  openFn?: (opts: {
    appPath?: string;
    mode?: GeminiSyncMode;
    preferWeb?: boolean;
    platform?: NodeJS.Platform;
  }) => GeminiOpenResult;
}

export interface SyncGeminiResult {
  found: boolean;
  sources: string[];
  prompt: string;
  markdown?: string;
  savedFilePath?: string;
  markdownFilePath?: string;
  copiedToClipboard: boolean;
  opened?: GeminiOpenResult;
}

export function buildGeminiMemoryPrompt(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
  pluginName?: string;
}): GeminiMemoryPromptResult {
  const paths = getPlatformPaths({
    homeDir: options?.homeDir,
    platform: options?.platform,
  });
  const pluginSlug = slugify(options?.pluginName || "migrated-claude");

  const aiMemoryCandidates = [
    path.join(paths.agyPluginsDir, pluginSlug, "rules", "claude-ai-memory.md"),
    path.join(paths.agyRulesDir, "claude-ai-memory.md"),
    path.join(paths.geminiDir, "claude-ai-memory.md"),
  ];
  const globalRuleCandidates = [
    path.join(paths.agyPluginsDir, pluginSlug, "rules", "claude-global.md"),
    path.join(paths.agyRulesDir, "claude-global.md"),
    path.join(paths.geminiDir, "claude-global-instructions.md"),
  ];

  const sources: string[] = [];
  let selectedText = "";

  for (const candidate of aiMemoryCandidates) {
    const raw = readTextSafe(candidate);
    if (raw && raw.trim()) {
      const parsed = parseFrontmatter(raw);
      const body = parsed.body.trim();
      if (body) {
        selectedText = body;
        sources.push(candidate);
        break;
      }
    }
  }

  if (!selectedText) {
    for (const candidate of globalRuleCandidates) {
      const raw = readTextSafe(candidate);
      if (raw && raw.trim()) {
        const parsed = parseFrontmatter(raw);
        const body = parsed.body.trim();
        if (body) {
          selectedText = body;
          sources.push(candidate);
          break;
        }
      }
    }
  }

  if (!selectedText) {
    return { prompt: null, markdown: null, sources: [] };
  }

  const markdown = [`# Migrated Claude Memory`, "", selectedText].join("\n");
  const prompt = [
    "Please remember the information below and save what is worth keeping to your memory / Saved info across all chats. Keep existing facts unless they conflict, list what you saved, and do not save passwords, keys, or other sensitive details.",
    "",
    selectedText,
  ].join("\n");

  return { prompt, markdown, sources };
}

export function detectGeminiApp(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
}): GeminiAppDetection {
  const platform = options?.platform ?? process.platform;
  const paths = getPlatformPaths({ homeDir: options?.homeDir, platform });

  if (platform === "darwin") {
    const candidates = [
      "/Applications/Gemini.app",
      path.join(paths.homeDir, "Applications", "Gemini.app"),
    ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return { installed: true, appPath: candidate };
        }
      } catch {
        // Ignore inaccessible Applications directory
      }
    }
  }

  return { installed: false };
}

export function copyToClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "darwin") {
    const res = spawnSync("pbcopy", [], { input: text, encoding: "utf8" });
    return res.status === 0;
  }
  if (platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" });
    return res.status === 0;
  }
  for (const [cmd, args] of [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
  ] as const) {
    const res = spawnSync(cmd, [...args], { input: text, encoding: "utf8" });
    if (res.status === 0) return true;
  }
  return false;
}

function openUrlOnPlatform(url: string, platform: NodeJS.Platform): void {
  if (platform === "darwin") {
    spawnSync("open", [url], { stdio: "ignore" });
  } else if (platform === "win32") {
    spawnSync("cmd", ["/c", "start", "", url], { stdio: "ignore" });
  } else {
    spawnSync("xdg-open", [url], { stdio: "ignore" });
  }
}

export function openGeminiTarget(options?: {
  appPath?: string;
  mode?: GeminiSyncMode;
  preferWeb?: boolean;
  platform?: NodeJS.Platform;
}): GeminiOpenResult {
  const platform = options?.platform ?? process.platform;
  const effectiveMode: GeminiSyncMode =
    options?.mode ?? (options?.preferWeb ? "web" : "auto");

  if (effectiveMode === "business") {
    openUrlOnPlatform(GEMINI_BUSINESS_URL, platform);
    return { mode: "business", target: GEMINI_BUSINESS_URL };
  }

  if (effectiveMode === "web" || options?.preferWeb) {
    openUrlOnPlatform(GEMINI_SAVED_INFO_URL, platform);
    return { mode: "web", target: GEMINI_SAVED_INFO_URL };
  }

  if (options?.appPath && platform === "darwin") {
    spawnSync("open", ["-a", options.appPath], { stdio: "ignore" });
    return { mode: "app", target: options.appPath };
  }

  openUrlOnPlatform(GEMINI_SAVED_INFO_URL, platform);
  return { mode: "web", target: GEMINI_SAVED_INFO_URL };
}

export function formatGeminiSyncGuide(result: SyncGeminiResult): string {
  const lines: string[] = [];
  if (result.savedFilePath) {
    lines.push(`Saved prompt to: ${result.savedFilePath}`);
  }
  if (result.markdownFilePath) {
    lines.push(`Saved Markdown export to: ${result.markdownFilePath}`);
  }
  lines.push(
    result.copiedToClipboard
      ? "Copied memory prompt to your clipboard."
      : "Could not copy automatically. Open the saved prompt file above and copy it.",
  );
  if (result.opened) {
    lines.push(`Opened Gemini (${result.opened.mode}): ${result.opened.target}`);
  }
  lines.push("");
  lines.push("How to save your memory:");
  lines.push("  Google Workspace / Gemini Business:");
  lines.push(
    `    1. Open ${GEMINI_BUSINESS_URL} -> Customize -> Memory -> Import with Gemini.`,
  );
  lines.push(
    "    2. Attach claude-memory-export.md (or paste with Cmd+V / Ctrl+V) and send.",
  );
  lines.push("    3. Open a new chat and ask what Gemini remembers to verify.");
  lines.push("  Personal Google account:");
  lines.push(
    `    Paste (Cmd+V / Ctrl+V) into Gemini.app or ${GEMINI_SAVED_INFO_URL}.`,
  );
  lines.push("");
  lines.push("If Gemini asks for memory consent or /saved-info redirects:");
  lines.push(
    `  1. Turn Web & App Activity ON at ${GOOGLE_ACTIVITY_CONTROLS_URL}.`,
  );
  lines.push(
    `  2. On Workspace accounts, consumer gemini.google.com often hides Saved info. Use ${GEMINI_BUSINESS_URL} instead.`,
  );
  lines.push(
    `  3. Workspace admins can check 'Enable memory and personalisation' at ${GEMINI_ADMIN_CONSOLE_URL} (and verify Gemini app / Gemini for business are ON in https://admin.google.com under AI and agents > Settings).`,
  );
  return lines.join("\n");
}

export function syncGeminiApp(
  options: SyncGeminiOptions = {},
): SyncGeminiResult {
  const platform = options.platform ?? process.platform;
  const pluginSlug = slugify(options.pluginName || "migrated-claude");
  const paths = getPlatformPaths({ homeDir: options.homeDir, platform });

  const { prompt, markdown, sources } = buildGeminiMemoryPrompt({
    homeDir: options.homeDir,
    platform,
    pluginName: pluginSlug,
  });

  if (!prompt || !markdown) {
    return {
      found: false,
      sources: [],
      prompt: "",
      copiedToClipboard: false,
    };
  }

  if (options.dryRun) {
    return {
      found: true,
      sources,
      prompt,
      markdown,
      copiedToClipboard: false,
    };
  }

  const pluginDir = path.join(paths.agyPluginsDir, pluginSlug);
  const saveDir = exists(pluginDir) ? pluginDir : paths.agyConfigDir;
  const savedFilePath = path.join(saveDir, "gemini-app-memory.txt");
  const markdownFilePath = path.join(saveDir, "claude-memory-export.md");
  writeFileAtomic(savedFilePath, prompt + "\n", { mode: 0o600 });
  writeFileAtomic(markdownFilePath, markdown + "\n", { mode: 0o600 });

  const copyFn = options.copyFn ?? copyToClipboard;
  const copiedToClipboard = copyFn(prompt, platform);

  const detectFn = options.detectAppFn ?? detectGeminiApp;
  const detection = detectFn({ homeDir: options.homeDir, platform });

  const openFn = options.openFn ?? openGeminiTarget;
  const effectiveMode: GeminiSyncMode =
    options.mode ?? (options.preferWeb ? "web" : "auto");
  const opened = openFn({
    appPath: detection.appPath,
    mode: effectiveMode,
    preferWeb: effectiveMode === "web",
    platform,
  });

  return {
    found: true,
    sources,
    prompt,
    markdown,
    savedFilePath,
    markdownFilePath,
    copiedToClipboard,
    opened,
  };
}
