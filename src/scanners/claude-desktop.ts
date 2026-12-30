import type { DiscoveredMcpServer, MigrationWarning } from "../types.js";
import { exists, readJsonSafe } from "../utils/fs.js";
import { getPlatformPaths } from "../utils/paths.js";
import { parseMcpServersMap } from "./claude-code.js";

export interface ClaudeDesktopScanResult {
  mcpServers: DiscoveredMcpServer[];
  warnings: MigrationWarning[];
}

export function scanClaudeDesktop(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
  desktopConfigPath?: string;
}): ClaudeDesktopScanResult {
  const paths = getPlatformPaths(options);
  const configPath = paths.claudeDesktopConfigPath;
  const warnings: MigrationWarning[] = [];

  if (!exists(configPath)) {
    return { mcpServers: [], warnings };
  }

  const parsed = readJsonSafe<Record<string, unknown>>(configPath);
  if (!parsed || typeof parsed !== "object") {
    warnings.push({
      severity: "warn",
      category: "mcp",
      sourcePath: configPath,
      message: `Could not parse Claude Desktop config at ${configPath}.`,
    });
    return { mcpServers: [], warnings };
  }

  const mcpServers = parseMcpServersMap(
    parsed.mcpServers,
    "claude-desktop",
    "global",
    configPath,
  );

  return { mcpServers, warnings };
}
