import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "./utils/frontmatter.js";
import { exists, readTextSafe, writeFileAtomic } from "./utils/fs.js";
import { getPlatformPaths, slugify } from "./utils/paths.js";

export const GEMINI_SAVED_INFO_URL = "https://gemini.google.com/saved-info";

export interface GeminiMemoryPromptResult {
  prompt: string | null;
  sources: string[];
}

export interface GeminiAppDetection {
  installed: boolean;
  appPath?: string;
}

export interface GeminiOpenResult {
  mode: "app" | "web";
  target: string;
}

export interface SyncGeminiOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  pluginName?: string;
  preferWeb?: boolean;
  dryRun?: boolean;
  detectAppFn?: (opts: {
    homeDir?: string;
    platform?: NodeJS.Platform;
  }) => GeminiAppDetection;
  copyFn?: (text: string, platform?: NodeJS.Platform) => boolean;
  openFn?: (opts: {
    appPath?: string;
    preferWeb?: boolean;
    platform?: NodeJS.Platform;
  }) => GeminiOpenResult;
}

export interface SyncGeminiResult {
  found: boolean;
  sources: string[];
  prompt: string;
  savedFilePath?: string;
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
    return { prompt: null, sources: [] };
  }

  const prompt = [
    "Please save the following context and preferences to my Saved info / Personal Intelligence so you remember them across all chats:",
    "",
    selectedText,
  ].join("\n");

  return { prompt, sources };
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

export function openGeminiTarget(options?: {
  appPath?: string;
  preferWeb?: boolean;
  platform?: NodeJS.Platform;
}): GeminiOpenResult {
  const platform = options?.platform ?? process.platform;
  if (!options?.preferWeb && options?.appPath && platform === "darwin") {
    spawnSync("open", ["-a", options.appPath], { stdio: "ignore" });
    return { mode: "app", target: options.appPath };
  }

  if (platform === "darwin") {
    spawnSync("open", [GEMINI_SAVED_INFO_URL], { stdio: "ignore" });
  } else if (platform === "win32") {
    spawnSync("cmd", ["/c", "start", "", GEMINI_SAVED_INFO_URL], {
      stdio: "ignore",
    });
  } else {
    spawnSync("xdg-open", [GEMINI_SAVED_INFO_URL], { stdio: "ignore" });
  }
  return { mode: "web", target: GEMINI_SAVED_INFO_URL };
}

export function syncGeminiApp(
  options: SyncGeminiOptions = {},
): SyncGeminiResult {
  const platform = options.platform ?? process.platform;
  const pluginSlug = slugify(options.pluginName || "migrated-claude");
  const paths = getPlatformPaths({ homeDir: options.homeDir, platform });

  const { prompt, sources } = buildGeminiMemoryPrompt({
    homeDir: options.homeDir,
    platform,
    pluginName: pluginSlug,
  });

  if (!prompt) {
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
      copiedToClipboard: false,
    };
  }

  const pluginDir = path.join(paths.agyPluginsDir, pluginSlug);
  const saveDir = exists(pluginDir) ? pluginDir : paths.agyConfigDir;
  const savedFilePath = path.join(saveDir, "gemini-app-memory.txt");
  writeFileAtomic(savedFilePath, prompt + "\n", { mode: 0o600 });

  const copyFn = options.copyFn ?? copyToClipboard;
  const copiedToClipboard = copyFn(prompt, platform);

  const detectFn = options.detectAppFn ?? detectGeminiApp;
  const detection = detectFn({ homeDir: options.homeDir, platform });

  const openFn = options.openFn ?? openGeminiTarget;
  const opened = openFn({
    appPath: detection.appPath,
    preferWeb: options.preferWeb,
    platform,
  });

  return {
    found: true,
    sources,
    prompt,
    savedFilePath,
    copiedToClipboard,
    opened,
  };
}
