/**
 * Pure client-side converter for Claude.ai data export (.zip) and
 * claude_desktop_config.json. Zero network requests, zero server uploads.
 * Works identically in modern browsers and Node.js (for Vitest).
 */

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

const SENSITIVE_KEY_RE =
  /key|token|secret|pass|auth|bearer|cookie|cred|private/i;
const SENSITIVE_VAL_RE =
  /(?:github_pat_[A-Za-z0-9_]+|gh[pous]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{8,})/i;

function sanitizeAgyMcpServerName(name, maxLen = 16) {
  let cleaned = String(name || "")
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

function disambiguateName(base, taken) {
  if (!Object.prototype.hasOwnProperty.call(taken, base)) {
    return base;
  }
  let n = 2;
  while (Object.prototype.hasOwnProperty.call(taken, `${base}-${n}`)) {
    n += 1;
  }
  return `${base}-${n}`;
}

function slugify(name) {
  return (
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/-{2,}/g, "-") || "item"
  );
}

function sanitizeZipPath(entryPath) {
  const normalized = String(entryPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!normalized || entryPath.startsWith("/") || /^[A-Za-z]:/.test(entryPath)) {
    return null;
  }
  const parts = normalized.split("/");
  if (parts.includes("..")) {
    return null;
  }
  return parts.filter((p) => p !== "" && p !== ".").join("/");
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function yamlEscape(val) {
  const str = String(val ?? "").replace(/\r?\n/g, " ").trim();
  if (/^[A-Za-z0-9 _./-]+$/.test(str) && str.length > 0) {
    return str;
  }
  return JSON.stringify(str);
}

function makeFrontmatter(fields, body) {
  const lines = ["---"];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null && String(v).length > 0) {
      lines.push(`${k}: ${yamlEscape(v)}`);
    }
  }
  lines.push("---", "");
  const cleanBody = String(body || "").replace(/^\r?\n+/, "");
  return `${lines.join("\n")}\n${cleanBody}${cleanBody.endsWith("\n") ? "" : "\n"}`;
}

function classifyTransport(raw) {
  const type = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : "";
  if (type === "sse") return "sse";
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.pathname === "/sse" || parsed.pathname.endsWith("/sse")) {
        return "sse";
      }
    } catch {
      if (url.endsWith("/sse")) return "sse";
    }
    return "http";
  }
  return "stdio";
}

function isSecretPlaceholder(val) {
  return /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(String(val || "").trim());
}

function redactMap(map) {
  if (!map || typeof map !== "object") return undefined;
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === "string" && (SENSITIVE_KEY_RE.test(k) || SENSITIVE_VAL_RE.test(v))) {
      out[k] = isSecretPlaceholder(v) ? v : "***REDACTED***";
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parameterizeMap(map, prefix, collectedVars) {
  if (!map || typeof map !== "object") return undefined;
  const out = { ...map };
  for (const [k, v] of Object.entries(out)) {
    if (
      typeof v === "string" &&
      (SENSITIVE_KEY_RE.test(k) || SENSITIVE_VAL_RE.test(v)) &&
      !isSecretPlaceholder(v)
    ) {
      const slug = k.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();
      const varName = prefix ? `${prefix}_${slug}` : slug;
      out[k] = /^Bearer\s+/i.test(v) ? `Bearer \${${varName}}` : `\${${varName}}`;
      collectedVars.add(varName);
    }
  }
  return out;
}

function parseMemories(data) {
  let conversationsMemory = "";
  const projectMemories = {};
  const items = Array.isArray(data) ? data : data ? [data] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.conversations_memory === "string" && item.conversations_memory.trim()) {
      conversationsMemory = conversationsMemory
        ? `${conversationsMemory}\n\n${item.conversations_memory.trim()}`
        : item.conversations_memory.trim();
    }
    if (item.project_memories && typeof item.project_memories === "object") {
      for (const [uuid, val] of Object.entries(item.project_memories)) {
        if (typeof val === "string" && val.trim()) {
          projectMemories[uuid] = val.trim();
        }
      }
    }
  }
  return { conversationsMemory, projectMemories };
}

function parseProjects(data) {
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? [data]
      : [];
  return items
    .filter((item) => item && typeof item === "object")
    .map((rec, idx) => ({
      uuid: typeof rec.uuid === "string" ? rec.uuid : `proj-${idx + 1}`,
      name:
        typeof rec.name === "string" && rec.name.trim()
          ? rec.name.trim()
          : `project-${idx + 1}`,
      description: typeof rec.description === "string" ? rec.description.trim() : "",
      promptTemplate:
        typeof rec.prompt_template === "string" ? rec.prompt_template.trim() : "",
      isStarterProject: Boolean(rec.is_starter_project),
      docs: Array.isArray(rec.docs)
        ? rec.docs
            .filter((d) => d && typeof d === "object")
            .map((d, dIdx) => ({
              fileName:
                typeof d.filename === "string"
                  ? d.filename
                  : typeof d.file_name === "string"
                    ? d.file_name
                    : `doc-${dIdx + 1}.md`,
              content:
                typeof d.content === "string"
                  ? d.content
                  : typeof d.text === "string"
                    ? d.text
                    : "",
            }))
        : [],
    }));
}

function extractMessageText(msg) {
  if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((b) => {
        if (typeof b === "string") return b;
        if (b && typeof b === "object" && b.type === "text" && typeof b.text === "string") {
          return b.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return "";
}

function parseConversations(data) {
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? [data]
      : [];
  return items
    .filter((item) => item && typeof item === "object")
    .map((rec) => ({
      name:
        typeof rec.name === "string" && rec.name.trim()
          ? rec.name.trim()
          : "Untitled conversation",
      createdAt: typeof rec.created_at === "string" ? rec.created_at : "",
      updatedAt: typeof rec.updated_at === "string" ? rec.updated_at : "",
      summary:
        typeof rec.summary === "string" && rec.summary.trim()
          ? rec.summary.trim()
          : "",
      messages: Array.isArray(rec.chat_messages)
        ? rec.chat_messages
            .filter((m) => m && typeof m === "object")
            .map((m) => ({
              sender: typeof m.sender === "string" ? m.sender : "unknown",
              text: extractMessageText(m),
            }))
        : [],
    }));
}

function getExt(fileName) {
  const idx = fileName.lastIndexOf(".");
  if (idx <= 0 || idx === fileName.length - 1) return ".md";
  return fileName.slice(idx);
}

function buildInstallGuide(pluginSlug, targetAgy, targetGemini, envVars, hasMemory) {
  const lines = [
    "# How to Install Your Migrated Claude Pack",
    "",
    "Generated 100% locally in your browser by `claude-to-agy`.",
    "",
  ];
  if (targetAgy) {
    lines.push(
      "## Antigravity (AGY)",
      "",
      `Copy the \`${pluginSlug}/\` folder into your global Antigravity plugins folder:`,
      "",
      "- **macOS / Linux**: `~/.gemini/config/plugins/" + pluginSlug + "`",
      "- **Windows**: `%USERPROFILE%\\.gemini\\config\\plugins\\" + pluginSlug + "`",
      "",
      "Or install with the CLI:",
      "```bash",
      `agy plugin install ./${pluginSlug}`,
      "```",
      "",
      "Then restart Antigravity or run `/skills reload` in `agy`.",
      "",
    );
  }
  if (targetGemini) {
    lines.push(
      "## Gemini CLI",
      "",
      "1. Copy `gemini/skills/*` into `~/.gemini/skills/`.",
      "2. Copy `gemini/claude-ai-memory.md` (if present) into `~/.gemini/` and add the line from `gemini/GEMINI-import.md` to `~/.gemini/GEMINI.md`.",
      "3. Merge `gemini/settings-mcp-snippet.json` (if present) into `~/.gemini/settings.json`.",
      "",
    );
  }
  if (hasMemory) {
    lines.push(
      "## Gemini Business & Consumer Gemini Memory",
      "",
      "1. **Google Workspace / Gemini Business (recommended for Work accounts)**: Open `https://enterprise.gemini.google.com`, go to **Customize > Memory > Import with Gemini**, attach `claude-memory-export.md` (at the root of this zip), and send.",
      "2. **Personal Google account**: Open `https://gemini.google.com/saved-info` (or `Gemini.app`) and paste the contents of `claude-memory-export.md` into Saved info or a chat.",
      "3. **If Gemini asks for memory consent or `/saved-info` redirects**:",
      "   - Turn **Web & App Activity** ON at `https://myactivity.google.com/activitycontrols`.",
      "   - On Google Workspace accounts, consumer `gemini.google.com` often hides Saved info. Use `https://enterprise.gemini.google.com` instead.",
      "   - Workspace admins can check **Enable memory and personalisation** at `https://gemini.admin.google.com/configurations` (and confirm `Gemini app` / `Gemini for business` are ON in `https://admin.google.com` under **AI and agents > Settings**).",
      "",
    );
  }
  if (envVars.length > 0) {
    lines.push(
      "## Environment Variables Required for MCP Servers",
      "",
      "Because **Replace secrets with `${VAR}` placeholders** was enabled, export these variables before starting Antigravity or Gemini CLI:",
      "",
      ...envVars.map((v) => `- \`${v}\``),
      "",
    );
  }
  lines.push(
    "## Conversation Archive",
    "",
    "If conversations were included, open `claude-archive/INDEX.md` locally to browse and search your exported chats.",
    "",
  );
  return lines.join("\n");
}

/**
 * Convert a Claude.ai export zip and/or claude_desktop_config.json into a ready-to-install migration pack zip.
 *
 * @param {object} input
 * @param {Uint8Array | null} [input.claudeExportZipBytes]
 * @param {string | null} [input.claudeDesktopJsonText]
 * @param {"agy" | "gemini-cli" | "both"} [input.target="both"]
 * @param {boolean} [input.wrapSse=false]
 * @param {boolean} [input.useEnvVars=true]
 * @param {string} [input.pluginName="migrated-claude"]
 * @param {{ unzipSync: Function, zipSync: Function }} fflateLib
 */
export function convertExportInBrowser(input, fflateLib) {
  const { unzipSync, zipSync } = fflateLib;
  const target = input.target || "both";
  const targetAgy = target === "agy" || target === "both";
  const targetGemini = target === "gemini-cli" || target === "both";
  const wrapSse = Boolean(input.wrapSse);
  const useEnvVars = input.useEnvVars !== false;
  const pluginSlug = slugify(input.pluginName || "migrated-claude");

  const warnings = [];
  const files = {};
  const addText = (filePath, text) => {
    files[filePath] = textEncoder.encode(text);
  };

  let conversationsMemory = "";
  let projectMemories = {};
  let projects = [];
  let conversations = [];
  let user = null;

  if (input.claudeExportZipBytes && input.claudeExportZipBytes.byteLength > 0) {
    const entries = unzipSync(input.claudeExportZipBytes);
    const jsonMap = {};
    const wanted = new Set([
      "users.json",
      "memories.json",
      "projects.json",
      "conversations.json",
    ]);

    for (const [rawName, bytes] of Object.entries(entries)) {
      const safeRel = sanitizeZipPath(rawName);
      if (!safeRel) {
        warnings.push(`Skipped unsafe zip entry path: ${rawName}`);
        continue;
      }
      const base = safeRel.split("/").pop();
      let bucket = wanted.has(base) ? base : null;
      if (!bucket) {
        if (/(?:^|\/)memories\/[^/]+\.json$/i.test(safeRel)) bucket = "memories.json";
        else if (/(?:^|\/)projects\/[^/]+\.json$/i.test(safeRel)) bucket = "projects.json";
        else if (/(?:^|\/)conversations\/[^/]+\.json$/i.test(safeRel)) bucket = "conversations.json";
        else if (/(?:^|\/)users\/[^/]+\.json$/i.test(safeRel)) bucket = "users.json";
      }
      if (bucket && !jsonMap[bucket]) {
        jsonMap[bucket] = textDecoder.decode(bytes);
      }
    }

    if (jsonMap["users.json"]) {
      const u = safeJsonParse(jsonMap["users.json"]);
      const rec = Array.isArray(u) ? u[0] : u;
      if (rec && typeof rec === "object") {
        user = {
          fullName: rec.full_name || rec.name || undefined,
          email: rec.email_address || rec.email || undefined,
        };
      }
    }
    if (jsonMap["memories.json"]) {
      const parsed = parseMemories(safeJsonParse(jsonMap["memories.json"]));
      conversationsMemory = parsed.conversationsMemory;
      projectMemories = parsed.projectMemories;
    }
    if (jsonMap["projects.json"]) {
      projects = parseProjects(safeJsonParse(jsonMap["projects.json"]));
    }
    if (jsonMap["conversations.json"]) {
      conversations = parseConversations(safeJsonParse(jsonMap["conversations.json"]));
    }
  }

  // Parse optional Claude Desktop config
  const agyMcpServers = {};
  const geminiMcpServers = {};
  const previewMcpServers = [];
  const envVars = new Set();

  if (input.claudeDesktopJsonText && input.claudeDesktopJsonText.trim()) {
    const parsedDesktop = safeJsonParse(input.claudeDesktopJsonText);
    if (!parsedDesktop || typeof parsedDesktop !== "object") {
      warnings.push("Could not parse claude_desktop_config.json (invalid JSON).");
    } else if (parsedDesktop.mcpServers && typeof parsedDesktop.mcpServers === "object") {
      for (const [name, raw] of Object.entries(parsedDesktop.mcpServers)) {
        if (!raw || typeof raw !== "object") continue;
        const transport = classifyTransport(raw);
        const url = typeof raw.url === "string" ? raw.url : raw.serverUrl;
        const serverSlug = name.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();

        const env = raw.env && typeof raw.env === "object"
          ? useEnvVars
            ? parameterizeMap(raw.env, "", envVars)
            : { ...raw.env }
          : undefined;
        const headers = raw.headers && typeof raw.headers === "object"
          ? useEnvVars
            ? parameterizeMap(raw.headers, serverSlug, envVars)
            : { ...raw.headers }
          : undefined;

        previewMcpServers.push({
          name,
          transport,
          env: redactMap(env),
          headers: redactMap(headers),
        });

        if (targetAgy) {
          let agyConfig = null;
          if (transport === "sse") {
            if (wrapSse && url) {
              const args = ["-y", "mcp-remote", url];
              if (headers) {
                for (const [hk, hv] of Object.entries(headers)) {
                  args.push("--header", `${hk}: ${hv}`);
                }
              }
              agyConfig = { command: "npx", args };
              warnings.push(`Wrapped legacy SSE MCP server '${name}' with mcp-remote.`);
            } else {
              warnings.push(
                `Skipped legacy SSE MCP server '${name}' for Antigravity (enable 'Wrap legacy SSE' or switch to Streamable HTTP).`,
              );
            }
          } else if (transport === "http" && url) {
            agyConfig = { url, ...(headers ? { headers } : {}) };
          } else if (typeof raw.command === "string") {
            agyConfig = {
              command: raw.command,
              ...(Array.isArray(raw.args) ? { args: raw.args } : {}),
              ...(env ? { env } : {}),
            };
          }
          if (agyConfig) {
            const agyName = disambiguateName(sanitizeAgyMcpServerName(name), agyMcpServers);
            if (agyName !== name) {
              warnings.push(
                `Renamed MCP server '${name}' to '${agyName}' for Antigravity (tool names allow only [A-Za-z0-9_-] and max 64 chars total).`,
              );
            }
            agyMcpServers[agyName] = agyConfig;
          }
        }

        if (targetGemini) {
          if (transport === "sse" && url) {
            geminiMcpServers[name] = { url, ...(headers ? { headers } : {}) };
          } else if (transport === "http" && url) {
            geminiMcpServers[name] = { httpUrl: url, ...(headers ? { headers } : {}) };
          } else if (typeof raw.command === "string") {
            geminiMcpServers[name] = {
              command: raw.command,
              ...(Array.isArray(raw.args) ? { args: raw.args } : {}),
              ...(env ? { env } : {}),
            };
          }
        }
      }
    }
  }

  // Emit AGY plugin files
  if (targetAgy) {
    addText(
      `${pluginSlug}/plugin.json`,
      JSON.stringify(
        {
          name: pluginSlug,
          version: "0.1.0",
          description: "Migrated Claude.ai & Claude Desktop customizations created by claude-to-agy.",
        },
        null,
        2,
      ) + "\n",
    );

    if (conversationsMemory) {
      addText(
        `${pluginSlug}/rules/claude-ai-memory.md`,
        makeFrontmatter(
          {
            trigger: "always_on",
            description: "Migrated Claude.ai user memory from data export",
          },
          conversationsMemory,
        ),
      );
    }

    if (Object.keys(agyMcpServers).length > 0) {
      addText(
        `${pluginSlug}/mcp_config.json`,
        JSON.stringify({ mcpServers: agyMcpServers }, null, 2) + "\n",
      );
    }
  }

  // Emit Gemini CLI files
  const geminiImports = [];
  if (targetGemini) {
    if (conversationsMemory) {
      addText("gemini/claude-ai-memory.md", `# Claude.ai User Memory\n\n${conversationsMemory}\n`);
      geminiImports.push("@claude-ai-memory.md");
    }
    if (Object.keys(geminiMcpServers).length > 0) {
      addText(
        "gemini/settings-mcp-snippet.json",
        JSON.stringify({ mcpServers: geminiMcpServers }, null, 2) + "\n",
      );
    }
    if (geminiImports.length > 0) {
      addText("gemini/GEMINI-import.md", `${geminiImports.join("\n")}\n`);
    }
  }

  // Projects -> skills
  let totalDocs = 0;
  const usedProjectSlugs = new Set();
  for (const proj of projects) {
    if (proj.isStarterProject) {
      warnings.push(`Skipped Claude.ai starter tutorial project '${proj.name}'.`);
      continue;
    }
    const baseSlug = slugify(proj.name);
    let projSlug = baseSlug;
    let n = 2;
    while (usedProjectSlugs.has(projSlug)) {
      projSlug = `${baseSlug}-${n}`;
      n += 1;
    }
    usedProjectSlugs.add(projSlug);
    const projMem = projectMemories[proj.uuid];
    const parts = [`# ${proj.name}`];
    if (proj.description) parts.push(proj.description);
    if (proj.promptTemplate) parts.push(`## Project Instructions\n\n${proj.promptTemplate}`);
    if (projMem) parts.push(`## Project Memory\n\n${projMem}`);

    const refLinks = [];
    for (let i = 0; i < proj.docs.length; i++) {
      const doc = proj.docs[i];
      totalDocs += 1;
      const baseSlug = slugify(doc.fileName.replace(/\.[^.]+$/, ""));
      const relRef = `references/${baseSlug}${getExt(doc.fileName)}`;
      refLinks.push(`- [${doc.fileName}](./${relRef})`);
      if (targetAgy) addText(`${pluginSlug}/skills/${projSlug}/${relRef}`, doc.content);
      if (targetGemini) addText(`gemini/skills/${projSlug}/${relRef}`, doc.content);
    }

    if (refLinks.length > 0) {
      parts.push(`## Reference Documents\n\n${refLinks.join("\n")}`);
    }

    const skillMd = makeFrontmatter(
      {
        name: projSlug,
        description:
          proj.description ||
          `Migrated Claude.ai Project '${proj.name}' with instructions and reference docs.`,
      },
      parts.join("\n\n"),
    );

    if (targetAgy) addText(`${pluginSlug}/skills/${projSlug}/SKILL.md`, skillMd);
    if (targetGemini) addText(`gemini/skills/${projSlug}/SKILL.md`, skillMd);
  }

  // Conversations archive
  if (conversations.length > 0) {
    const indexLines = [
      "# Claude.ai Conversation Archive",
      "",
      `Archived ${conversations.length} conversation(s).`,
      "",
      "| Date | Title | Messages | File |",
      "| --- | --- | --- | --- |",
    ];
    conversations.forEach((conv, idx) => {
      const datePrefix = conv.createdAt ? conv.createdAt.slice(0, 10) : "undated";
      const fileName = `${datePrefix}-${slugify(conv.name).slice(0, 48)}-${idx + 1}.md`;
      const relPath = `conversations/${fileName}`;
      indexLines.push(
        `| ${datePrefix} | ${conv.name.replace(/\|/g, "\\|")} | ${conv.messages.length} | [Open](${relPath}) |`,
      );
      const body = [`# ${conv.name}`, ""];
      if (conv.createdAt) body.push(`- **Created**: ${conv.createdAt}`);
      if (conv.updatedAt) body.push(`- **Updated**: ${conv.updatedAt}`);
      if (conv.summary) body.push("", "## Summary", "", conv.summary);
      body.push("", "## Transcript", "");
      for (const m of conv.messages) {
        body.push(`### ${m.sender === "human" ? "User" : "Claude"}`, "", m.text.trim(), "");
      }
      addText(`claude-archive/${relPath}`, body.join("\n"));
    });
    addText("claude-archive/INDEX.md", indexLines.join("\n") + "\n");
  }

  if (conversationsMemory) {
    addText("claude-memory-export.md", `# Migrated Claude Memory\n\n${conversationsMemory}\n`);
  }

  addText(
    "INSTALL.md",
    buildInstallGuide(
      pluginSlug,
      targetAgy,
      targetGemini,
      Array.from(envVars).sort(),
      Boolean(conversationsMemory),
    ),
  );

  const zipBytes = zipSync(files);
  return {
    zipBytes,
    preview: {
      hasMemory: Boolean(conversationsMemory),
      projectCount: projects.length,
      docCount: totalDocs,
      conversationCount: conversations.length,
      mcpServers: previewMcpServers,
      fileCount: Object.keys(files).length,
      envVars: Array.from(envVars).sort(),
      user: user ? { hasUser: true } : undefined,
    },
    warnings,
  };
}
