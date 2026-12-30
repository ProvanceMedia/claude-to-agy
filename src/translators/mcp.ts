import type {
  DiscoveredMcpServer,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { parameterizeMcpSecrets } from "../utils/redact.js";

export function sanitizeAgyMcpServerName(name: string, maxLen = 16): string {
  let cleaned = name
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen);
    const lastSep = Math.max(cleaned.lastIndexOf("-"), cleaned.lastIndexOf("_"));
    if (lastSep >= 4) {
      cleaned = cleaned.slice(0, lastSep);
    }
    cleaned = cleaned.replace(/[-_]+$/g, "");
  }
  return cleaned || "mcp-server";
}

function disambiguateName(base: string, taken: Record<string, unknown>): string {
  if (!Object.prototype.hasOwnProperty.call(taken, base)) {
    return base;
  }
  let n = 2;
  while (Object.prototype.hasOwnProperty.call(taken, `${base}-${n}`)) {
    n += 1;
  }
  return `${base}-${n}`;
}

export interface TranslateMcpInput {
  mcpServers: DiscoveredMcpServer[];
  targetAgy: boolean;
  targetGemini: boolean;
  agyMcpConfigPath: string;
  geminiSettingsPath: string;
  wrapSse?: boolean;
  useEnvVars?: boolean;
}

function buildAgyServerConfig(
  server: DiscoveredMcpServer,
  wrapSse: boolean,
): { config?: Record<string, unknown>; warning?: MigrationWarning } {
  if (server.transport === "sse") {
    if (!wrapSse || !server.url) {
      return {
        warning: {
          severity: "action-required",
          category: "mcp",
          sourcePath: server.sourcePath,
          message: `MCP server '${server.name}' uses legacy SSE transport (${server.url ?? "no url"}), which Antigravity does not support directly.`,
          suggestion:
            "Re-run with --wrap-sse to bridge it via `npx -y mcp-remote <url>`, or switch to a Streamable HTTP (/mcp) endpoint.",
        },
      };
    }

    const args = ["-y", "mcp-remote", server.url];
    if (server.headers) {
      for (const [k, v] of Object.entries(server.headers)) {
        args.push("--header", `${k}: ${v}`);
      }
    }
    return {
      config: {
        command: "npx",
        args,
      },
      warning: {
        severity: "info",
        category: "mcp",
        sourcePath: server.sourcePath,
        message: `Wrapped legacy SSE MCP server '${server.name}' with 'npx -y mcp-remote'.`,
      },
    };
  }

  if (server.transport === "http" && server.url) {
    return {
      config: {
        url: server.url,
        ...(server.headers && Object.keys(server.headers).length > 0
          ? { headers: server.headers }
          : {}),
      },
    };
  }

  if (server.command) {
    return {
      config: {
        command: server.command,
        ...(server.args ? { args: server.args } : {}),
        ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
      },
    };
  }

  return {
    warning: {
      severity: "warn",
      category: "mcp",
      sourcePath: server.sourcePath,
      message: `Skipped MCP server '${server.name}': missing both 'command' and 'url'.`,
    },
  };
}

function buildGeminiServerConfig(
  server: DiscoveredMcpServer,
): Record<string, unknown> | undefined {
  if (server.transport === "sse" && server.url) {
    return {
      url: server.url,
      ...(server.headers && Object.keys(server.headers).length > 0
        ? { headers: server.headers }
        : {}),
    };
  }
  if (server.transport === "http" && server.url) {
    return {
      httpUrl: server.url,
      ...(server.headers && Object.keys(server.headers).length > 0
        ? { headers: server.headers }
        : {}),
    };
  }
  if (server.command) {
    return {
      command: server.command,
      ...(server.args ? { args: server.args } : {}),
      ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
    };
  }
  return undefined;
}

export function translateMcpServers(input: TranslateMcpInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
  envVariables: string[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  // Deduplicate by server name (workspace overrides global, later overrides earlier on identical config)
  const deduped = new Map<string, DiscoveredMcpServer>();
  for (const server of input.mcpServers) {
    const existing = deduped.get(server.name);
    if (!existing) {
      deduped.set(server.name, server);
      continue;
    }
    if (existing.scope === "global" && server.scope === "workspace") {
      deduped.set(server.name, server);
    } else if (existing.source !== server.source) {
      const sameEndpoint =
        existing.command === server.command &&
        JSON.stringify(existing.args ?? []) === JSON.stringify(server.args ?? []) &&
        existing.url === server.url;
      if (!sameEndpoint) {
        warnings.push({
          severity: "warn",
          category: "mcp",
          sourcePath: server.sourcePath,
          message: `Duplicate MCP server name '${server.name}' from ${server.source} conflicts with ${existing.source}; keeping '${existing.source}'.`,
        });
      }
    }
  }

  let servers = Array.from(deduped.values());
  let envVariables: string[] = [];
  if (input.useEnvVars) {
    const parameterized = parameterizeMcpSecrets(servers);
    servers = parameterized.servers;
    envVariables = parameterized.variables;
    if (envVariables.length > 0) {
      warnings.push({
        severity: "info",
        category: "mcp",
        message: `Parameterized ${envVariables.length} MCP secret(s) as \${VAR} placeholders: ${envVariables.join(", ")}.`,
        suggestion: "Set these environment variables before starting Antigravity or Gemini CLI.",
      });
    }
  }

  const agyServers: Record<string, unknown> = {};
  const geminiServers: Record<string, unknown> = {};

  for (const server of servers) {
    if (input.targetAgy) {
      const { config, warning } = buildAgyServerConfig(server, Boolean(input.wrapSse));
      if (warning) warnings.push(warning);
      if (config) {
        const sanitizedBase = sanitizeAgyMcpServerName(server.name);
        const agyName = disambiguateName(sanitizedBase, agyServers);
        if (agyName !== server.name) {
          warnings.push({
            severity: "info",
            category: "mcp",
            sourcePath: server.sourcePath,
            message: `Renamed MCP server '${server.name}' to '${agyName}' for Antigravity (tool names allow only [A-Za-z0-9_-] and max 64 chars total).`,
          });
        }
        agyServers[agyName] = config;
      }
    }
    if (input.targetGemini) {
      const config = buildGeminiServerConfig(server);
      if (config) geminiServers[server.name] = config;
    }
  }

  if (input.targetAgy && Object.keys(agyServers).length > 0) {
    actions.push({
      kind: "merge-json",
      targetPath: input.agyMcpConfigPath,
      targetProduct: "agy",
      category: "mcp",
      description: `Merge ${Object.keys(agyServers).length} MCP server(s) into mcp_config.json`,
      sensitive: true,
      mergeStrategy: "mcp-config",
      jsonPayload: { mcpServers: agyServers },
    });
  }

  if (input.targetGemini && Object.keys(geminiServers).length > 0) {
    actions.push({
      kind: "merge-json",
      targetPath: input.geminiSettingsPath,
      targetProduct: "gemini-cli",
      category: "mcp",
      description: `Merge ${Object.keys(geminiServers).length} MCP server(s) into Gemini CLI settings.json`,
      sensitive: true,
      mergeStrategy: "gemini-settings",
      jsonPayload: { mcpServers: geminiServers },
    });
  }

  return { actions, warnings, envVariables };
}
