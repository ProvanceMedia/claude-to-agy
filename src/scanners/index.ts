import os from "node:os";
import path from "node:path";
import type { ScanOptions, ScanResult, SourceProduct } from "../types.js";
import { scanClaudeCodeGlobal, scanClaudeCodeWorkspace } from "./claude-code.js";
import { scanClaudeDesktop } from "./claude-desktop.js";
import { scanClaudeAiExport } from "./claude-export.js";

const DEFAULT_SOURCES: SourceProduct[] = [
  "claude-code-global",
  "claude-code-workspace",
  "claude-desktop",
  "claude-ai-export",
];

export function scanAllSources(options: ScanOptions = {}): ScanResult {
  const activeSources = new Set<SourceProduct>(options.sources ?? DEFAULT_SOURCES);
  const result: ScanResult = {
    instructions: [],
    rules: [],
    skills: [],
    commands: [],
    agents: [],
    mcpServers: [],
    permissions: [],
    hooks: [],
    autoMemories: [],
    claudePlugins: [],
    warnings: [],
    skippedTempMemoryCount: 0,
  };

  if (activeSources.has("claude-code-global")) {
    const globalScan = scanClaudeCodeGlobal({
      homeDir: options.homeDir,
      platform: options.platform,
      workspaceDir: options.workspaceDir,
      includeTempMemories: options.includeTempMemories,
    });
    mergeInto(result, globalScan);
  }

  if (activeSources.has("claude-code-workspace") && options.workspaceDir) {
    const resolvedHome = path.resolve(options.homeDir ?? os.homedir());
    const resolvedWs = path.resolve(options.workspaceDir);
    if (resolvedWs === resolvedHome) {
      result.warnings.push({
        severity: "info",
        category: "general",
        message:
          "Skipped workspace scan for home directory (~) to avoid duplicating global ~/.claude/ files.",
      });
    } else {
      const wsScan = scanClaudeCodeWorkspace(options.workspaceDir);
      mergeInto(result, wsScan);
    }
  }

  if (activeSources.has("claude-desktop")) {
    const desktopScan = scanClaudeDesktop({
      homeDir: options.homeDir,
      platform: options.platform,
      desktopConfigPath: options.desktopConfigPath,
    });
    result.mcpServers.push(...desktopScan.mcpServers);
    result.warnings.push(...desktopScan.warnings);
  }

  if (activeSources.has("claude-ai-export") && options.exportPath) {
    const exportScan = scanClaudeAiExport(options.exportPath);
    result.claudeAiExport = exportScan.claudeAiExport;
    result.warnings.push(...exportScan.warnings);
  }

  if (result.skippedTempMemoryCount > 0) {
    result.warnings.push({
      severity: "info",
      category: "memory",
      message: `Skipped ${result.skippedTempMemoryCount} temporary-path auto-memory folder(s) (/tmp, /var/folders, etc.). Pass --include-temp-memories to include them.`,
    });
  }

  if (result.claudePlugins.length > 0) {
    result.warnings.push({
      severity: "info",
      category: "plugins",
      message: `Found ${result.claudePlugins.length} installed Claude Code plugin(s) under ~/.claude/plugins/.`,
      suggestion:
        "Run `agy plugin import claude` after migration to import user-scope Claude plugins directly.",
    });
  }

  return result;
}

function mergeInto(target: ScanResult, part: Omit<ScanResult, "claudeAiExport">): void {
  target.instructions.push(...part.instructions);
  target.rules.push(...part.rules);
  target.skills.push(...part.skills);
  target.commands.push(...part.commands);
  target.agents.push(...part.agents);
  target.mcpServers.push(...part.mcpServers);
  target.permissions.push(...part.permissions);
  target.hooks.push(...part.hooks);
  target.autoMemories.push(...part.autoMemories);
  target.claudePlugins.push(...part.claudePlugins);
  target.warnings.push(...part.warnings);
  target.skippedTempMemoryCount += part.skippedTempMemoryCount;
}

export { scanClaudeCodeGlobal, scanClaudeCodeWorkspace } from "./claude-code.js";
export { scanClaudeDesktop } from "./claude-desktop.js";
export { scanClaudeAiExport } from "./claude-export.js";
