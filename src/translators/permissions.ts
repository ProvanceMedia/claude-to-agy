import type {
  DiscoveredPermissionRule,
  MigrationWarning,
  PermissionChecklist,
  PlannedFileAction,
} from "../types.js";
import { containsEmbeddedSecret } from "../utils/redact.js";

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern: string): string {
  return pattern.split("*").map(escapeRegex).join(".*");
}

function normalizeClaudePath(arg: string): string {
  const trimmed = arg.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("//")) {
    return `/${trimmed.replace(/^\/+/, "")}`;
  }
  return trimmed;
}

function isEphemeralSessionPermission(raw: string): boolean {
  if (raw.includes("\n") || raw.includes("\r")) {
    return true;
  }
  if (raw.includes("/.claude/projects/") || raw.includes("/tool-results/")) {
    return true;
  }
  return false;
}

function translateBashTarget(rawArg: string): string {
  const trimmed = rawArg.trim();
  // Convert Claude prefix syntax `cmd:*` or `cmd *` -> prefix match
  if (trimmed.endsWith(":*")) {
    const prefix = trimmed.slice(0, -2).trim();
    return prefix ? `command(${prefix})` : "command(*)";
  }
  if (trimmed.endsWith(" *") && !trimmed.slice(0, -2).includes("*")) {
    const prefix = trimmed.slice(0, -2).trim();
    return prefix ? `command(${prefix})` : "command(*)";
  }
  if (trimmed.includes("*")) {
    return `command(regex:${globToRegex(trimmed)})`;
  }
  return `command(${trimmed})`;
}

export function translateSinglePermissionForAgy(
  raw: string,
): { agyRule?: string; appLabel?: string; section?: string; unmapped?: boolean } {
  const trimmed = raw.trim();

  if (trimmed === "Bash") {
    return { agyRule: "command(*)", appLabel: "*", section: "Terminal commands" };
  }
  if (trimmed === "Read" || trimmed === "Glob" || trimmed === "Grep" || trimmed === "LS") {
    return { agyRule: "read_file(*)", appLabel: "*", section: "File reads" };
  }
  if (trimmed === "Write" || trimmed === "Edit" || trimmed === "MultiEdit") {
    return { agyRule: "write_file(*)", appLabel: "*", section: "File writes" };
  }
  if (trimmed === "WebFetch" || trimmed === "WebSearch") {
    return { agyRule: "read_url(*)", appLabel: "*", section: "Read URLs" };
  }

  const mcpMatch = trimmed.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  if (mcpMatch) {
    const server = mcpMatch[1];
    const tool = mcpMatch[2];
    const target = `${server}/${tool}`;
    return { agyRule: `mcp(${target})`, appLabel: target, section: "MCP tools" };
  }

  const fnMatch = trimmed.match(/^([A-Za-z]+)\((.*)\)$/);
  if (!fnMatch) {
    return { unmapped: true };
  }

  const tool = fnMatch[1];
  const arg = fnMatch[2].trim();

  if (tool === "Bash") {
    const rule = translateBashTarget(arg);
    const inner = rule.slice("command(".length, -1);
    return { agyRule: rule, appLabel: inner, section: "Terminal commands" };
  }
  if (tool === "Read" || tool === "Glob" || tool === "Grep") {
    const target = normalizeClaudePath(arg) || "*";
    return { agyRule: `read_file(${target})`, appLabel: target, section: "File reads" };
  }
  if (tool === "Write" || tool === "Edit" || tool === "MultiEdit") {
    const target = normalizeClaudePath(arg) || "*";
    return { agyRule: `write_file(${target})`, appLabel: target, section: "File writes" };
  }
  if (tool === "WebFetch") {
    const domain = arg.startsWith("domain:") ? arg.slice("domain:".length).trim() : arg;
    return { agyRule: `read_url(${domain || "*"})`, appLabel: domain || "*", section: "Read URLs" };
  }
  if (tool === "ClaudeInChromeDomain") {
    const domain = arg || "*";
    return { agyRule: `execute_url(${domain})`, appLabel: domain, section: "Execute URLs" };
  }

  return { unmapped: true };
}

export function translateSinglePermissionForGemini(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "Bash") return "run_shell_command";
  if (trimmed === "Read") return "read_file";
  if (trimmed === "Write") return "write_file";
  if (trimmed === "Edit" || trimmed === "MultiEdit") return "replace";

  const fnMatch = trimmed.match(/^([A-Za-z]+)\((.*)\)$/);
  if (!fnMatch) return undefined;
  const tool = fnMatch[1];
  const arg = fnMatch[2].trim();
  if (tool === "Bash") {
    const clean = arg.replace(/:?\*$/, "").trim();
    return clean ? `run_shell_command(${clean})` : "run_shell_command";
  }
  if (tool === "Read") {
    const target = normalizeClaudePath(arg);
    return target ? `read_file(${target})` : "read_file";
  }
  if (tool === "Write") {
    const target = normalizeClaudePath(arg);
    return target ? `write_file(${target})` : "write_file";
  }
  if (tool === "Edit" || tool === "MultiEdit") {
    const target = normalizeClaudePath(arg);
    return target ? `replace(${target})` : "replace";
  }
  return undefined;
}

export interface TranslatePermissionsInput {
  permissions: DiscoveredPermissionRule[];
  targetAgy: boolean;
  targetGemini: boolean;
  agyCliSettingsPath: string;
  geminiSettingsPath: string;
}

export function translatePermissions(input: TranslatePermissionsInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
  agyAppPermissionChecklist: PermissionChecklist;
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  const agyAllow = new Set<string>();
  const agyAsk = new Set<string>();
  const agyDeny = new Set<string>();

  const checklistAllow = new Set<string>();
  const checklistAsk = new Set<string>();
  const checklistDeny = new Set<string>();

  const geminiAllow = new Set<string>();
  const geminiExclude = new Set<string>();

  let skippedSecretCount = 0;
  let skippedEphemeralCount = 0;

  for (const perm of input.permissions) {
    if (containsEmbeddedSecret(perm.raw)) {
      skippedSecretCount += 1;
      continue;
    }
    if (isEphemeralSessionPermission(perm.raw)) {
      skippedEphemeralCount += 1;
      continue;
    }

    if (input.targetAgy) {
      const translated = translateSinglePermissionForAgy(perm.raw);
      if (translated.unmapped || !translated.agyRule) {
        warnings.push({
          severity: "warn",
          category: "permissions",
          sourcePath: perm.sourcePath,
          message: `Unmapped Claude permission rule '${perm.raw}' (${perm.bucket}); skipped.`,
        });
      } else {
        const entry = translated.section
          ? `${translated.section}: ${translated.appLabel}`
          : translated.agyRule;
        if (perm.bucket === "allow") {
          agyAllow.add(translated.agyRule);
          checklistAllow.add(entry);
        } else if (perm.bucket === "ask") {
          agyAsk.add(translated.agyRule);
          checklistAsk.add(entry);
        } else {
          agyDeny.add(translated.agyRule);
          checklistDeny.add(entry);
        }
      }
    }

    if (input.targetGemini) {
      const gRule = translateSinglePermissionForGemini(perm.raw);
      if (gRule) {
        if (perm.bucket === "allow") {
          geminiAllow.add(gRule);
        } else if (perm.bucket === "deny") {
          geminiExclude.add(gRule);
        }
      }
    }
  }

  if (skippedSecretCount > 0) {
    warnings.push({
      severity: "warn",
      category: "permissions",
      message: `Skipped ${skippedSecretCount} permission rule(s) containing embedded secrets/credentials (never migrated or printed).`,
    });
  }
  if (skippedEphemeralCount > 0) {
    warnings.push({
      severity: "info",
      category: "permissions",
      message: `Skipped ${skippedEphemeralCount} ephemeral session permission rule(s) (multiline commands or .claude/projects/.../tool-results paths).`,
    });
  }

  if (
    input.targetAgy &&
    (agyAllow.size > 0 || agyAsk.size > 0 || agyDeny.size > 0)
  ) {
    actions.push({
      kind: "merge-json",
      targetPath: input.agyCliSettingsPath,
      targetProduct: "agy",
      category: "permissions",
      description: `Merge permission rules into AGY CLI settings.json (allow:${agyAllow.size}, ask:${agyAsk.size}, deny:${agyDeny.size})`,
      sensitive: true,
      mergeStrategy: "agy-cli-settings",
      jsonPayload: {
        permissions: {
          allow: Array.from(agyAllow),
          ask: Array.from(agyAsk),
          deny: Array.from(agyDeny),
        },
      },
    });
  }

  if (
    input.targetGemini &&
    (geminiAllow.size > 0 || geminiExclude.size > 0)
  ) {
    actions.push({
      kind: "merge-json",
      targetPath: input.geminiSettingsPath,
      targetProduct: "gemini-cli",
      category: "permissions",
      description: `Merge tool permissions into Gemini CLI settings.json (allowed:${geminiAllow.size}, exclude:${geminiExclude.size})`,
      sensitive: true,
      mergeStrategy: "gemini-settings",
      jsonPayload: {
        tools: {
          ...(geminiAllow.size > 0 ? { allowed: Array.from(geminiAllow) } : {}),
          ...(geminiExclude.size > 0 ? { exclude: Array.from(geminiExclude) } : {}),
        },
      },
    });
  }

  return {
    actions,
    warnings,
    agyAppPermissionChecklist: {
      allow: Array.from(checklistAllow),
      ask: Array.from(checklistAsk),
      deny: Array.from(checklistDeny),
    },
  };
}
