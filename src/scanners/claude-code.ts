import fs from "node:fs";
import path from "node:path";
import type {
  DiscoveredAgent,
  DiscoveredAutoMemory,
  DiscoveredClaudePlugin,
  DiscoveredCommand,
  DiscoveredHook,
  DiscoveredInstruction,
  DiscoveredMcpServer,
  DiscoveredMemoryEntry,
  DiscoveredPermissionRule,
  DiscoveredRule,
  DiscoveredSkill,
  MemoryEntryType,
  MigrationWarning,
  SourceProduct,
} from "../types.js";
import { parseFrontmatter } from "../utils/frontmatter.js";
import {
  exists,
  isDirectory,
  listFilesRecursive,
  readJsonSafe,
  readTextSafe,
} from "../utils/fs.js";
import {
  decodeClaudeProjectPath,
  getPlatformPaths,
  isTempProjectPath,
} from "../utils/paths.js";

export interface ClaudeCodeScanResult {
  instructions: DiscoveredInstruction[];
  rules: DiscoveredRule[];
  skills: DiscoveredSkill[];
  commands: DiscoveredCommand[];
  agents: DiscoveredAgent[];
  mcpServers: DiscoveredMcpServer[];
  permissions: DiscoveredPermissionRule[];
  hooks: DiscoveredHook[];
  autoMemories: DiscoveredAutoMemory[];
  claudePlugins: DiscoveredClaudePlugin[];
  warnings: MigrationWarning[];
  skippedTempMemoryCount: number;
}

export function classifyMcpTransport(
  raw: Record<string, unknown>,
): "stdio" | "http" | "sse" {
  const type = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : "";

  if (type === "sse") {
    return "sse";
  }
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.pathname === "/sse" || parsed.pathname.endsWith("/sse")) {
        return "sse";
      }
    } catch {
      if (url.endsWith("/sse")) {
        return "sse";
      }
    }
    return "http";
  }
  return "stdio";
}

export function parseMcpServersMap(
  map: unknown,
  source: SourceProduct,
  scope: "global" | "workspace",
  sourcePath: string,
): DiscoveredMcpServer[] {
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return [];
  }
  const results: DiscoveredMcpServer[] = [];
  for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const raw = value as Record<string, unknown>;
    const transport = classifyMcpTransport(raw);
    const command = typeof raw.command === "string" ? raw.command : undefined;
    const args = Array.isArray(raw.args)
      ? raw.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env =
      raw.env && typeof raw.env === "object" && !Array.isArray(raw.env)
        ? Object.fromEntries(
            Object.entries(raw.env as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const url =
      typeof raw.url === "string"
        ? raw.url
        : typeof raw.serverUrl === "string"
          ? raw.serverUrl
          : undefined;
    const headers =
      raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)
        ? Object.fromEntries(
            Object.entries(raw.headers as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;

    results.push({
      source,
      scope,
      sourcePath,
      name,
      transport,
      command,
      args,
      env,
      url,
      headers,
      raw,
    });
  }
  return results;
}

function scanSkillsDir(
  skillsDir: string,
  scope: "global" | "workspace",
): DiscoveredSkill[] {
  if (!isDirectory(skillsDir)) return [];
  const results: DiscoveredSkill[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(skillsDir, entry.name);
    const skillMdPath = path.join(skillDir, "SKILL.md");
    const raw = readTextSafe(skillMdPath);
    if (raw === null) continue;

    const parsed = parseFrontmatter(raw);
    const allFiles = listFilesRecursive(skillDir);
    const extraFiles = allFiles.filter((f) => f !== "SKILL.md");
    const name =
      typeof parsed.data.name === "string" && parsed.data.name.trim()
        ? parsed.data.name.trim()
        : entry.name;

    results.push({
      scope,
      sourcePath: skillMdPath,
      skillDir,
      name,
      frontmatter: parsed.data,
      body: parsed.body,
      extraFiles,
    });
  }
  return results;
}

function scanCommandsDir(
  commandsDir: string,
  scope: "global" | "workspace",
): DiscoveredCommand[] {
  if (!isDirectory(commandsDir)) return [];
  const files = listFilesRecursive(commandsDir).filter((f) =>
    f.toLowerCase().endsWith(".md"),
  );
  const results: DiscoveredCommand[] = [];

  for (const relPath of files) {
    const fullPath = path.join(commandsDir, relPath);
    const raw = readTextSafe(fullPath);
    if (raw === null) continue;

    const parsed = parseFrontmatter(raw);
    const relativeName = relPath.replace(/\.md$/i, "").replace(/\\/g, "/");
    const description =
      typeof parsed.data.description === "string"
        ? parsed.data.description.trim()
        : undefined;

    results.push({
      scope,
      sourcePath: fullPath,
      relativeName,
      description,
      body: parsed.body,
    });
  }
  return results;
}

function scanAgentsDir(
  agentsDir: string,
  scope: "global" | "workspace",
): DiscoveredAgent[] {
  if (!isDirectory(agentsDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: DiscoveredAgent[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const fullPath = path.join(agentsDir, entry.name);
    const raw = readTextSafe(fullPath);
    if (raw === null) continue;

    const parsed = parseFrontmatter(raw);
    const baseName = entry.name.replace(/\.md$/i, "");
    const name =
      typeof parsed.data.name === "string" && parsed.data.name.trim()
        ? parsed.data.name.trim()
        : baseName;

    results.push({
      scope,
      sourcePath: fullPath,
      name,
      frontmatter: parsed.data,
      body: parsed.body,
    });
  }
  return results;
}

function scanRulesDir(
  rulesDir: string,
  scope: "global" | "workspace",
): DiscoveredRule[] {
  if (!isDirectory(rulesDir)) return [];
  const files = listFilesRecursive(rulesDir).filter((f) =>
    f.toLowerCase().endsWith(".md"),
  );
  const results: DiscoveredRule[] = [];

  for (const relPath of files) {
    const fullPath = path.join(rulesDir, relPath);
    const raw = readTextSafe(fullPath);
    if (raw === null) continue;

    const parsed = parseFrontmatter(raw);
    let pathsGlobs: string[] | undefined;
    if (typeof parsed.data.paths === "string") {
      pathsGlobs = parsed.data.paths
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (Array.isArray(parsed.data.paths)) {
      pathsGlobs = parsed.data.paths
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (typeof parsed.data.globs === "string") {
      pathsGlobs = parsed.data.globs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const description =
      typeof parsed.data.description === "string"
        ? parsed.data.description.trim()
        : undefined;

    results.push({
      scope,
      sourcePath: fullPath,
      relativePath: relPath.replace(/\\/g, "/"),
      name: path.basename(relPath, path.extname(relPath)),
      pathsGlobs: pathsGlobs && pathsGlobs.length > 0 ? pathsGlobs : undefined,
      description,
      body: parsed.body,
    });
  }
  return results;
}

function scanSettingsFile(
  settingsPath: string,
  scope: "global" | "workspace",
): {
  permissions: DiscoveredPermissionRule[];
  hooks: DiscoveredHook[];
  autoMemoryDirectory?: string;
} {
  const settings = readJsonSafe<Record<string, unknown>>(settingsPath);
  const permissions: DiscoveredPermissionRule[] = [];
  const hooks: DiscoveredHook[] = [];

  if (!settings || typeof settings !== "object") {
    return { permissions, hooks };
  }

  const autoMemoryDirectory =
    typeof settings.autoMemoryDirectory === "string"
      ? settings.autoMemoryDirectory
      : undefined;

  if (settings.permissions && typeof settings.permissions === "object") {
    const perms = settings.permissions as Record<string, unknown>;
    for (const bucket of ["allow", "deny", "ask"] as const) {
      const list = perms[bucket];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item === "string" && item.trim()) {
          permissions.push({
            scope,
            sourcePath: settingsPath,
            bucket,
            raw: item.trim(),
          });
        }
      }
    }
  }

  if (settings.hooks && typeof settings.hooks === "object") {
    const hooksObj = settings.hooks as Record<string, unknown>;
    for (const [event, groups] of Object.entries(hooksObj)) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!group || typeof group !== "object") continue;
        const g = group as Record<string, unknown>;
        const matcher = typeof g.matcher === "string" ? g.matcher : undefined;
        const handlers = Array.isArray(g.hooks) ? g.hooks : [];
        for (const handler of handlers) {
          if (!handler || typeof handler !== "object") continue;
          const h = handler as Record<string, unknown>;
          const type = typeof h.type === "string" ? h.type : "command";
          const command = typeof h.command === "string" ? h.command : undefined;
          const args = Array.isArray(h.args)
            ? h.args.filter((a): a is string => typeof a === "string")
            : undefined;
          const timeout =
            typeof h.timeout === "number" ? h.timeout : undefined;

          hooks.push({
            scope,
            sourcePath: settingsPath,
            event,
            matcher,
            command,
            args,
            type,
            timeout,
            raw: h,
          });
        }
      }
    }
  }

  return { permissions, hooks, autoMemoryDirectory };
}

function normalizeMemoryType(val: unknown): MemoryEntryType {
  if (typeof val !== "string") return "unknown";
  const lower = val.trim().toLowerCase();
  if (
    lower === "user" ||
    lower === "feedback" ||
    lower === "project" ||
    lower === "reference"
  ) {
    return lower;
  }
  return "unknown";
}

function scanMemoryFolder(
  encodedDir: string,
  memoryDir: string,
  resolvedProjectPath: string | undefined,
  includeTempMemories: boolean,
): { memory?: DiscoveredAutoMemory; skippedTemp: boolean } {
  const isTemp = isTempProjectPath(resolvedProjectPath ?? encodedDir);
  if (isTemp && !includeTempMemories) {
    return { skippedTemp: true };
  }

  const indexContent = readTextSafe(path.join(memoryDir, "MEMORY.md")) ?? undefined;
  let files: string[];
  try {
    files = fs
      .readdirSync(memoryDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".md"))
      .map((d) => d.name)
      .sort();
  } catch {
    return { skippedTemp: false };
  }

  const entries: DiscoveredMemoryEntry[] = [];
  for (const filename of files) {
    if (filename === "MEMORY.md") continue;
    const fullPath = path.join(memoryDir, filename);
    const raw = readTextSafe(fullPath);
    if (raw === null || !raw.trim()) continue;
    const parsed = parseFrontmatter(raw);
    const name =
      typeof parsed.data.name === "string" && parsed.data.name.trim()
        ? parsed.data.name.trim()
        : filename.replace(/\.md$/i, "");
    const description =
      typeof parsed.data.description === "string"
        ? parsed.data.description.trim()
        : undefined;
    entries.push({
      filename,
      sourcePath: fullPath,
      name,
      description,
      type: normalizeMemoryType(parsed.data.type),
      body: parsed.body.trim(),
    });
  }

  if (!indexContent && entries.length === 0) {
    return { skippedTemp: false };
  }

  return {
    skippedTemp: false,
    memory: {
      encodedDir,
      memoryDir,
      resolvedProjectPath,
      isTempPath: isTemp,
      indexContent,
      entries,
    },
  };
}

function scanClaudePlugins(claudeDir: string): DiscoveredClaudePlugin[] {
  const pluginsDir = path.join(claudeDir, "plugins");
  if (!isDirectory(pluginsDir)) return [];

  const found = new Map<string, DiscoveredClaudePlugin>();
  const installedJson = readJsonSafe<Record<string, unknown>>(
    path.join(pluginsDir, "installed_plugins.json"),
  );
  if (installedJson && typeof installedJson === "object") {
    const pluginsMap =
      installedJson.plugins && typeof installedJson.plugins === "object"
        ? (installedJson.plugins as Record<string, unknown>)
        : installedJson;
    for (const [key, val] of Object.entries(pluginsMap)) {
      if (key === "version") continue;
      if (Array.isArray(val) && val.length > 0 && typeof val[0] === "object") {
        const first = val[0] as Record<string, unknown>;
        if (typeof first.installPath === "string") {
          found.set(key, { name: key, sourcePath: first.installPath });
          continue;
        }
      }
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        const installPath =
          typeof obj.installPath === "string" ? obj.installPath : pluginsDir;
        found.set(key, { name: key, sourcePath: installPath });
      }
    }
  }

  try {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "cache" || entry.name === "marketplaces") continue;
      if (!found.has(entry.name)) {
        found.set(entry.name, {
          name: entry.name,
          sourcePath: path.join(pluginsDir, entry.name),
        });
      }
    }
  } catch {
    // Ignore unreadable plugin dir
  }

  return Array.from(found.values());
}

export function scanClaudeCodeGlobal(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
  workspaceDir?: string;
  includeTempMemories?: boolean;
}): ClaudeCodeScanResult {
  const paths = getPlatformPaths(options);
  const result: ClaudeCodeScanResult = {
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

  // Global CLAUDE.md
  const globalClaudeMd = path.join(paths.claudeDir, "CLAUDE.md");
  const globalMdContent = readTextSafe(globalClaudeMd);
  if (globalMdContent !== null && globalMdContent.trim()) {
    result.instructions.push({
      scope: "global",
      sourcePath: globalClaudeMd,
      content: globalMdContent,
      byteSize: Buffer.byteLength(globalMdContent, "utf8"),
      isLocal: false,
    });
  }

  result.skills.push(...scanSkillsDir(path.join(paths.claudeDir, "skills"), "global"));
  result.commands.push(
    ...scanCommandsDir(path.join(paths.claudeDir, "commands"), "global"),
  );
  result.agents.push(...scanAgentsDir(path.join(paths.claudeDir, "agents"), "global"));
  result.rules.push(...scanRulesDir(path.join(paths.claudeDir, "rules"), "global"));

  let customAutoMemoryDir: string | undefined;
  for (const filename of ["settings.json", "settings.local.json"]) {
    const settingsPath = path.join(paths.claudeDir, filename);
    if (!exists(settingsPath)) continue;
    const parsed = scanSettingsFile(settingsPath, "global");
    result.permissions.push(...parsed.permissions);
    result.hooks.push(...parsed.hooks);
    if (parsed.autoMemoryDirectory) {
      customAutoMemoryDir = parsed.autoMemoryDirectory;
    }
  }

  // ~/.claude.json MCP servers
  const claudeJson = readJsonSafe<Record<string, unknown>>(paths.claudeJsonPath);
  if (claudeJson && typeof claudeJson === "object") {
    result.mcpServers.push(
      ...parseMcpServersMap(
        claudeJson.mcpServers,
        "claude-code-global",
        "global",
        paths.claudeJsonPath,
      ),
    );
    if (
      options?.workspaceDir &&
      claudeJson.projects &&
      typeof claudeJson.projects === "object"
    ) {
      const resolvedWs = path.resolve(options.workspaceDir);
      const projects = claudeJson.projects as Record<string, unknown>;
      const projEntry = projects[resolvedWs];
      if (projEntry && typeof projEntry === "object") {
        result.mcpServers.push(
          ...parseMcpServersMap(
            (projEntry as Record<string, unknown>).mcpServers,
            "claude-code-workspace",
            "workspace",
            paths.claudeJsonPath,
          ),
        );
      }
    }
  }

  // Auto-memory directories under ~/.claude/projects/*/memory/
  const projectsDir = path.join(paths.claudeDir, "projects");
  if (isDirectory(projectsDir)) {
    try {
      for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const memoryDir = path.join(projectsDir, entry.name, "memory");
        if (!isDirectory(memoryDir)) continue;
        const decoded = decodeClaudeProjectPath(entry.name);
        const { memory, skippedTemp } = scanMemoryFolder(
          entry.name,
          memoryDir,
          decoded,
          Boolean(options?.includeTempMemories),
        );
        if (skippedTemp) {
          result.skippedTempMemoryCount += 1;
        } else if (memory) {
          result.autoMemories.push(memory);
        }
      }
    } catch {
      // Ignore unreadable projects directory
    }
  }

  // Custom autoMemoryDirectory if configured
  if (customAutoMemoryDir) {
    const resolvedCustom = customAutoMemoryDir.startsWith("~/")
      ? path.join(paths.homeDir, customAutoMemoryDir.slice(2))
      : path.resolve(customAutoMemoryDir);
    if (isDirectory(resolvedCustom)) {
      const { memory, skippedTemp } = scanMemoryFolder(
        path.basename(resolvedCustom),
        resolvedCustom,
        undefined,
        Boolean(options?.includeTempMemories),
      );
      if (skippedTemp) {
        result.skippedTempMemoryCount += 1;
      } else if (memory) {
        result.autoMemories.push(memory);
      }
    }
  }

  result.claudePlugins.push(...scanClaudePlugins(paths.claudeDir));

  return result;
}

export function scanClaudeCodeWorkspace(workspaceDir: string): ClaudeCodeScanResult {
  const root = path.resolve(workspaceDir);
  const dotClaude = path.join(root, ".claude");
  const result: ClaudeCodeScanResult = {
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

  for (const candidate of [
    { rel: "CLAUDE.md", isLocal: false },
    { rel: "CLAUDE.local.md", isLocal: true },
    { rel: path.join(".claude", "CLAUDE.md"), isLocal: false },
  ]) {
    const fullPath = path.join(root, candidate.rel);
    const content = readTextSafe(fullPath);
    if (content !== null && content.trim()) {
      result.instructions.push({
        scope: "workspace",
        sourcePath: fullPath,
        content,
        byteSize: Buffer.byteLength(content, "utf8"),
        isLocal: candidate.isLocal,
      });
    }
  }

  result.rules.push(...scanRulesDir(path.join(dotClaude, "rules"), "workspace"));
  result.skills.push(...scanSkillsDir(path.join(dotClaude, "skills"), "workspace"));
  result.commands.push(
    ...scanCommandsDir(path.join(dotClaude, "commands"), "workspace"),
  );
  result.agents.push(...scanAgentsDir(path.join(dotClaude, "agents"), "workspace"));

  for (const filename of ["settings.json", "settings.local.json"]) {
    const settingsPath = path.join(dotClaude, filename);
    if (!exists(settingsPath)) continue;
    const parsed = scanSettingsFile(settingsPath, "workspace");
    result.permissions.push(...parsed.permissions);
    result.hooks.push(...parsed.hooks);
  }

  const mcpJsonPath = path.join(root, ".mcp.json");
  const mcpJson = readJsonSafe<Record<string, unknown>>(mcpJsonPath);
  if (mcpJson && typeof mcpJson === "object") {
    result.mcpServers.push(
      ...parseMcpServersMap(
        mcpJson.mcpServers,
        "claude-code-workspace",
        "workspace",
        mcpJsonPath,
      ),
    );
  }

  return result;
}
