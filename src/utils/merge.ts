import type { JsonMergeStrategy } from "../types.js";

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

function uniqueStrings(existing: unknown, incoming: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const arr of [existing, incoming]) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === "string" && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

export function mergeJsonWithStrategy(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  strategy: JsonMergeStrategy,
  force = false,
): Record<string, unknown> {
  const result = { ...existing };

  if (strategy === "mcp-config") {
    const existingServers = asRecord(result.mcpServers);
    const incomingServers = asRecord(incoming.mcpServers);
    for (const [name, config] of Object.entries(incomingServers)) {
      if (Object.prototype.hasOwnProperty.call(existingServers, name) && !force) {
        continue;
      }
      existingServers[name] = config;
    }
    result.mcpServers = existingServers;
    return result;
  }

  if (strategy === "agy-hooks") {
    for (const [hookName, spec] of Object.entries(incoming)) {
      if (Object.prototype.hasOwnProperty.call(result, hookName) && !force) {
        continue;
      }
      result[hookName] = spec;
    }
    return result;
  }

  if (strategy === "agy-cli-settings") {
    const existingPerms = asRecord(result.permissions);
    const incomingPerms = asRecord(incoming.permissions);
    result.permissions = {
      ...existingPerms,
      allow: uniqueStrings(existingPerms.allow, incomingPerms.allow),
      ask: uniqueStrings(existingPerms.ask, incomingPerms.ask),
      deny: uniqueStrings(existingPerms.deny, incomingPerms.deny),
    };
    return result;
  }

  if (strategy === "gemini-settings") {
    if (incoming.mcpServers) {
      const existingServers = asRecord(result.mcpServers);
      const incomingServers = asRecord(incoming.mcpServers);
      for (const [name, config] of Object.entries(incomingServers)) {
        if (Object.prototype.hasOwnProperty.call(existingServers, name) && !force) {
          continue;
        }
        existingServers[name] = config;
      }
      result.mcpServers = existingServers;
    }

    if (incoming.tools) {
      const existingTools = asRecord(result.tools);
      const incomingTools = asRecord(incoming.tools);
      const nextTools: Record<string, unknown> = { ...existingTools };
      if (incomingTools.allowed) {
        nextTools.allowed = uniqueStrings(existingTools.allowed, incomingTools.allowed);
      }
      if (incomingTools.exclude) {
        nextTools.exclude = uniqueStrings(existingTools.exclude, incomingTools.exclude);
      }
      result.tools = nextTools;
    }

    if (incoming.hooks) {
      const existingHooks = asRecord(result.hooks);
      const incomingHooks = asRecord(incoming.hooks);
      for (const [event, groups] of Object.entries(incomingHooks)) {
        const existingGroups = Array.isArray(existingHooks[event])
          ? [...(existingHooks[event] as unknown[])]
          : [];
        const incomingGroups = Array.isArray(groups) ? groups : [];
        const seen = new Set(existingGroups.map((g) => JSON.stringify(g)));
        for (const group of incomingGroups) {
          const key = JSON.stringify(group);
          if (!seen.has(key)) {
            seen.add(key);
            existingGroups.push(group);
          }
        }
        existingHooks[event] = existingGroups;
      }
      result.hooks = existingHooks;
    }

    return result;
  }

  return { ...existing, ...incoming };
}

export function upsertManagedMarkdownBlock(
  existingContent: string,
  markerId: string,
  blockContent: string,
): string {
  const startMarker = `<!-- claude-to-agy:${markerId}:start -->`;
  const endMarker = `<!-- claude-to-agy:${markerId}:end -->`;
  const wrapped = `${startMarker}\n${blockContent.trimEnd()}\n${endMarker}`;

  const startIdx = existingContent.indexOf(startMarker);
  const endIdx = existingContent.indexOf(endMarker);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx);
    const after = existingContent.slice(endIdx + endMarker.length);
    return `${before}${wrapped}${after}`.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  }

  if (!existingContent.trim()) {
    return `${wrapped}\n`;
  }

  return `${existingContent.trimEnd()}\n\n${wrapped}\n`;
}
