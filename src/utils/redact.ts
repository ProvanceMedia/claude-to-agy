import type { DiscoveredMcpServer } from "../types.js";

const SENSITIVE_KEY_PATTERN =
  /key|token|secret|pass|auth|bearer|cookie|cred|private/i;

export const REDACTED_VALUE = "***REDACTED***";
export const REDACTED_PERMISSION_VALUE = "***REDACTED_PERMISSION_WITH_SECRET***";

const EMBEDDED_TOKEN_PATTERN =
  /(?:github_pat_[A-Za-z0-9_]+|gh[pous]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{8,})/i;

const INLINE_CREDENTIAL_ASSIGN_PATTERN =
  /(?:^|[\s(;|&])(?:export\s+)?[A-Z0-9_]*(?:TOKEN|SECRET|PASS|PASSWORD|SSHPASS|API_KEY|PRIVATE_KEY|AUTH|COOKIE|CREDENTIAL)[A-Z0-9_]*=['"]?[^'"\s$)]+/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function isSensitiveStringValue(value: string): boolean {
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value.trim())) {
    return false;
  }
  return (
    /^sk-[A-Za-z0-9_-]{12,}/.test(value) ||
    /^github_pat_[A-Za-z0-9_]+/.test(value) ||
    /^gh[pous]_[A-Za-z0-9]{16,}/.test(value) ||
    /^xox[baprs]-[A-Za-z0-9-]{12,}/.test(value) ||
    /^Bearer\s+[A-Za-z0-9._-]{12,}/i.test(value) ||
    /^AIza[0-9A-Za-z_-]{20,}/.test(value) ||
    /^AKIA[0-9A-Z]{16}/.test(value)
  );
}

export function containsEmbeddedSecret(text: string): boolean {
  if (EMBEDDED_TOKEN_PATTERN.test(text)) {
    return true;
  }
  if (INLINE_CREDENTIAL_ASSIGN_PATTERN.test(text)) {
    return true;
  }
  return false;
}

export function redactPermissionString(raw: string): string {
  return containsEmbeddedSecret(raw) ? REDACTED_PERMISSION_VALUE : raw;
}

export function redactObject<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => redactObject(item)) as unknown as T;
  }
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (typeof value === "string") {
        if (isSensitiveKey(key) || isSensitiveStringValue(value)) {
          out[key] =
            /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value.trim()) ? value : REDACTED_VALUE;
        } else {
          out[key] = value;
        }
      } else if (key === "env" && value && typeof value === "object" && !Array.isArray(value)) {
        const redactedEnv: Record<string, unknown> = {};
        for (const [envKey, envVal] of Object.entries(value as Record<string, unknown>)) {
          if (typeof envVal === "string") {
            redactedEnv[envKey] =
              isSensitiveKey(envKey) || isSensitiveStringValue(envVal)
                ? /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(envVal.trim())
                  ? envVal
                  : REDACTED_VALUE
                : envVal;
          } else {
            redactedEnv[envKey] = redactObject(envVal);
          }
        }
        out[key] = redactedEnv;
      } else if (key === "headers" && value && typeof value === "object" && !Array.isArray(value)) {
        const redactedHeaders: Record<string, unknown> = {};
        for (const [hKey, hVal] of Object.entries(value as Record<string, unknown>)) {
          if (typeof hVal === "string") {
            redactedHeaders[hKey] =
              isSensitiveKey(hKey) || isSensitiveStringValue(hVal)
                ? /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(hVal.trim())
                  ? hVal
                  : REDACTED_VALUE
                : hVal;
          } else {
            redactedHeaders[hKey] = redactObject(hVal);
          }
        }
        out[key] = redactedHeaders;
      } else {
        out[key] = redactObject(value);
      }
    }
    return out as T;
  }
  if (typeof input === "string" && isSensitiveStringValue(input)) {
    return REDACTED_VALUE as unknown as T;
  }
  return input;
}

export function redactMcpServer(server: DiscoveredMcpServer): DiscoveredMcpServer {
  return {
    ...server,
    env: server.env ? redactObject({ env: server.env }).env : undefined,
    headers: server.headers
      ? redactObject({ headers: server.headers }).headers
      : undefined,
    raw: redactObject(server.raw),
  };
}

export function redactMcpConfig<T extends Record<string, unknown>>(config: T): T {
  return redactObject(config);
}

export function parameterizeMcpSecrets(servers: DiscoveredMcpServer[]): {
  servers: DiscoveredMcpServer[];
  variables: string[];
} {
  const variables = new Set<string>();

  const nextServers = servers.map((server) => {
    const nextEnv: Record<string, string> | undefined = server.env
      ? { ...server.env }
      : undefined;
    const nextHeaders: Record<string, string> | undefined = server.headers
      ? { ...server.headers }
      : undefined;

    if (nextEnv) {
      for (const [key, val] of Object.entries(nextEnv)) {
        if (
          (isSensitiveKey(key) || isSensitiveStringValue(val)) &&
          !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(val.trim())
        ) {
          const varName = key.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();
          nextEnv[key] = `\${${varName}}`;
          variables.add(varName);
        }
      }
    }

    if (nextHeaders) {
      const serverSlug = server.name.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
      for (const [key, val] of Object.entries(nextHeaders)) {
        if (
          (isSensitiveKey(key) || isSensitiveStringValue(val)) &&
          !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(val.trim())
        ) {
          const hSlug = key.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
          const varName = `${serverSlug}_${hSlug}`;
          if (/^Bearer\s+/i.test(val)) {
            nextHeaders[key] = `Bearer \${${varName}}`;
          } else {
            nextHeaders[key] = `\${${varName}}`;
          }
          variables.add(varName);
        }
      }
    }

    return {
      ...server,
      env: nextEnv,
      headers: nextHeaders,
    };
  });

  return {
    servers: nextServers,
    variables: Array.from(variables).sort(),
  };
}
