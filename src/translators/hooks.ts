import path from "node:path";
import { CLAUDE_HOOK_SHIM_SOURCE } from "../shims/claude-hook-shim.js";
import type {
  DiscoveredHook,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { slugify } from "../utils/paths.js";

const CLAUDE_TO_AGY_EVENTS: Record<string, string> = {
  PreToolUse: "PreToolUse",
  PostToolUse: "PostToolUse",
  SessionStart: "SessionStart",
  UserPromptSubmit: "PreInvocation",
  Stop: "Stop",
};

const CLAUDE_TO_GEMINI_EVENTS: Record<string, string> = {
  PreToolUse: "BeforeTool",
  PostToolUse: "AfterTool",
  SessionStart: "SessionStart",
};

const CLAUDE_TO_AGY_TOOL_TOKENS: Record<string, string[]> = {
  Bash: ["run_command"],
  Read: ["read_file"],
  Glob: ["read_file"],
  Grep: ["read_file"],
  Write: ["write_file"],
  Edit: ["edit_file"],
  MultiEdit: ["edit_file"],
  WebSearch: ["search_web"],
  WebFetch: ["search_web"],
  Task: ["invoke_subagent"],
};

const CLAUDE_TO_GEMINI_TOOL_TOKENS: Record<string, string[]> = {
  Bash: ["run_shell_command"],
  Read: ["read_file"],
  Write: ["write_file"],
  Edit: ["replace"],
  MultiEdit: ["replace"],
};

export function translateMatcher(
  matcher: string | undefined,
  toolMap: Record<string, string[]>,
): string {
  if (!matcher || matcher === "*" || matcher === ".*") {
    return ".*";
  }
  const parts = matcher
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);
  const mapped = new Set<string>();
  for (const part of parts) {
    const tokens = toolMap[part];
    if (tokens) {
      for (const t of tokens) mapped.add(t);
    } else {
      mapped.add(part);
    }
  }
  return Array.from(mapped).join("|") || ".*";
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function buildCommandString(hook: DiscoveredHook): string | undefined {
  if (!hook.command) return undefined;
  if (!hook.args || hook.args.length === 0) return hook.command;
  return [hook.command, ...hook.args.map(shellQuote)].join(" ");
}

export interface TranslateHooksInput {
  hooks: DiscoveredHook[];
  targetAgy: boolean;
  targetGemini: boolean;
  agyGlobalHooksPath: string;
  agyGlobalHooksShimPath: string;
  agyGlobalShimCommandRef: string;
  geminiSettingsPath: string;
  workspaceDir?: string;
  useHookShim: boolean;
}

export function translateHooks(input: TranslateHooksInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  const globalAgyHooks: Record<string, Record<string, unknown[]>> = {};
  const workspaceAgyHooks: Record<string, Record<string, unknown[]>> = {};
  const geminiGlobalHooks: Record<string, unknown[]> = {};
  const geminiWorkspaceHooks: Record<string, unknown[]> = {};

  let needsGlobalShim = false;
  let needsWorkspaceShim = false;

  for (let i = 0; i < input.hooks.length; i++) {
    const hook = input.hooks[i];
    if (hook.type !== "command") {
      warnings.push({
        severity: "warn",
        category: "hooks",
        sourcePath: hook.sourcePath,
        message: `Skipped ${hook.event} hook of unsupported type '${hook.type}' (only 'command' hooks are supported).`,
      });
      continue;
    }

    const cmd = buildCommandString(hook);
    if (!cmd) {
      warnings.push({
        severity: "warn",
        category: "hooks",
        sourcePath: hook.sourcePath,
        message: `Skipped ${hook.event} hook with missing command.`,
      });
      continue;
    }

    const isGlobal = hook.scope === "global";

    if (input.targetAgy) {
      const agyEvent = CLAUDE_TO_AGY_EVENTS[hook.event];
      if (!agyEvent) {
        warnings.push({
          severity: "warn",
          category: "hooks",
          sourcePath: hook.sourcePath,
          message: `Skipped Claude hook event '${hook.event}' (no direct Antigravity equivalent).`,
        });
      } else {
        const hookName = `claude-${slugify(hook.event)}-${i + 1}`;
        const bucket = isGlobal ? globalAgyHooks : workspaceAgyHooks;
        if (!bucket[hookName]) bucket[hookName] = {};
        if (!bucket[hookName][agyEvent]) bucket[hookName][agyEvent] = [];

        let finalCommand = cmd;
        if (input.useHookShim) {
          const shimRef = isGlobal
            ? input.agyGlobalShimCommandRef
            : "./hooks/claude-hook-shim.mjs";
          finalCommand = `node ${shimRef} -- ${cmd}`;
          if (isGlobal) needsGlobalShim = true;
          else needsWorkspaceShim = true;
        } else if (i === 0) {
          warnings.push({
            severity: "warn",
            category: "hooks",
            sourcePath: hook.sourcePath,
            message:
              "Hook shim disabled (--no-hook-shim): Claude snake_case hooks may need manual rewriting to AGY camelCase protojson.",
          });
        }

        const handler: Record<string, unknown> = {
          type: "command",
          command: finalCommand,
          ...(hook.timeout !== undefined ? { timeout: hook.timeout } : {}),
        };

        if (agyEvent === "PreToolUse" || agyEvent === "PostToolUse") {
          bucket[hookName][agyEvent].push({
            matcher: translateMatcher(hook.matcher, CLAUDE_TO_AGY_TOOL_TOKENS),
            hooks: [handler],
          });
        } else {
          bucket[hookName][agyEvent].push(handler);
        }
      }
    }

    if (input.targetGemini) {
      const geminiEvent = CLAUDE_TO_GEMINI_EVENTS[hook.event];
      if (geminiEvent) {
        const bucket = isGlobal ? geminiGlobalHooks : geminiWorkspaceHooks;
        if (!bucket[geminiEvent]) bucket[geminiEvent] = [];
        bucket[geminiEvent].push({
          matcher:
            geminiEvent === "SessionStart"
              ? hook.matcher ?? "startup"
              : translateMatcher(hook.matcher, CLAUDE_TO_GEMINI_TOOL_TOKENS),
          hooks: [
            {
              name: `claude-${slugify(hook.event)}-${i + 1}`,
              type: "command",
              command: cmd,
              timeout: (hook.timeout ?? 30) * 1000,
            },
          ],
        });
      }
    }
  }

  if (needsGlobalShim) {
    actions.push({
      kind: "create",
      targetPath: input.agyGlobalHooksShimPath,
      targetProduct: "agy",
      category: "hooks",
      description: "Install Claude-to-AGY hook compatibility shim",
      content: CLAUDE_HOOK_SHIM_SOURCE,
      executable: true,
      overwrite: true,
    });
  }

  if (needsWorkspaceShim && input.workspaceDir) {
    actions.push({
      kind: "create",
      targetPath: path.join(
        path.resolve(input.workspaceDir),
        ".agents",
        "hooks",
        "claude-hook-shim.mjs",
      ),
      targetProduct: "agy",
      category: "hooks",
      description: "Install workspace Claude-to-AGY hook compatibility shim",
      content: CLAUDE_HOOK_SHIM_SOURCE,
      executable: true,
      overwrite: true,
    });
  }

  if (Object.keys(globalAgyHooks).length > 0) {
    actions.push({
      kind: "merge-json",
      targetPath: input.agyGlobalHooksPath,
      targetProduct: "agy",
      category: "hooks",
      description: `Merge ${Object.keys(globalAgyHooks).length} hook(s) into AGY hooks.json`,
      mergeStrategy: "agy-hooks",
      jsonPayload: globalAgyHooks,
    });
  }

  if (Object.keys(workspaceAgyHooks).length > 0 && input.workspaceDir) {
    actions.push({
      kind: "merge-json",
      targetPath: path.join(path.resolve(input.workspaceDir), ".agents", "hooks.json"),
      targetProduct: "agy",
      category: "hooks",
      description: `Merge ${Object.keys(workspaceAgyHooks).length} workspace hook(s) into .agents/hooks.json`,
      mergeStrategy: "agy-hooks",
      jsonPayload: workspaceAgyHooks,
    });
  }

  if (Object.keys(geminiGlobalHooks).length > 0) {
    actions.push({
      kind: "merge-json",
      targetPath: input.geminiSettingsPath,
      targetProduct: "gemini-cli",
      category: "hooks",
      description: "Merge hooks into Gemini CLI settings.json",
      sensitive: true,
      mergeStrategy: "gemini-settings",
      jsonPayload: { hooks: geminiGlobalHooks },
    });
  }

  if (Object.keys(geminiWorkspaceHooks).length > 0 && input.workspaceDir) {
    actions.push({
      kind: "merge-json",
      targetPath: path.join(path.resolve(input.workspaceDir), ".gemini", "settings.json"),
      targetProduct: "gemini-cli",
      category: "hooks",
      description: "Merge workspace hooks into .gemini/settings.json",
      sensitive: true,
      mergeStrategy: "gemini-settings",
      jsonPayload: { hooks: geminiWorkspaceHooks },
    });
  }

  return { actions, warnings };
}
