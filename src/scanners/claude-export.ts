import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import type {
  ClaudeAiConversation,
  ClaudeAiMessage,
  ClaudeAiProject,
  ClaudeAiProjectDoc,
  DiscoveredClaudeAiExport,
  MigrationWarning,
} from "../types.js";
import { exists, isDirectory } from "../utils/fs.js";
import { sanitizeZipEntryPath } from "../utils/paths.js";

const decoder = new TextDecoder("utf-8");

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseUsers(data: unknown): DiscoveredClaudeAiExport["user"] {
  const obj = Array.isArray(data) ? data[0] : data;
  if (!obj || typeof obj !== "object") return undefined;
  const rec = obj as Record<string, unknown>;
  const fullName =
    typeof rec.full_name === "string"
      ? rec.full_name
      : typeof rec.name === "string"
        ? rec.name
        : undefined;
  const email =
    typeof rec.email_address === "string"
      ? rec.email_address
      : typeof rec.email === "string"
        ? rec.email
        : undefined;
  if (!fullName && !email) return undefined;
  return { fullName, email };
}

function parseMemories(data: unknown): {
  conversationsMemory?: string;
  projectMemories: Record<string, string>;
} {
  const projectMemories: Record<string, string> = {};
  let conversationsMemory: string | undefined;

  const items = Array.isArray(data) ? data : data ? [data] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.conversations_memory === "string" && rec.conversations_memory.trim()) {
      conversationsMemory = conversationsMemory
        ? `${conversationsMemory}\n\n${rec.conversations_memory.trim()}`
        : rec.conversations_memory.trim();
    }
    if (rec.project_memories && typeof rec.project_memories === "object") {
      for (const [projectUuid, text] of Object.entries(
        rec.project_memories as Record<string, unknown>,
      )) {
        if (typeof text === "string" && text.trim()) {
          projectMemories[projectUuid] = text.trim();
        }
      }
    }
  }

  return { conversationsMemory, projectMemories };
}

function parseProjects(data: unknown): ClaudeAiProject[] {
  if (!Array.isArray(data)) return [];
  const projects: ClaudeAiProject[] = [];

  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const uuid = typeof rec.uuid === "string" ? rec.uuid : "";
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : uuid || "unnamed-project";
    const description =
      typeof rec.description === "string" ? rec.description.trim() : "";
    const promptTemplate =
      typeof rec.prompt_template === "string" ? rec.prompt_template.trim() : "";

    const docs: ClaudeAiProjectDoc[] = [];
    if (Array.isArray(rec.docs)) {
      for (const doc of rec.docs) {
        if (!doc || typeof doc !== "object") continue;
        const d = doc as Record<string, unknown>;
        const fileName =
          typeof d.filename === "string"
            ? d.filename
            : typeof d.file_name === "string"
              ? d.file_name
              : `doc-${docs.length + 1}.md`;
        const content =
          typeof d.content === "string"
            ? d.content
            : typeof d.text === "string"
              ? d.text
              : "";
        docs.push({
          uuid: typeof d.uuid === "string" ? d.uuid : `doc-${docs.length + 1}`,
          fileName,
          content,
        });
      }
    }

    projects.push({ uuid, name, description, promptTemplate, docs });
  }

  return projects;
}

function extractMessageText(msg: Record<string, unknown>): string {
  if (typeof msg.text === "string" && msg.text.trim()) {
    return msg.text;
  }
  if (Array.isArray(msg.content)) {
    const parts: string[] = [];
    for (const block of msg.content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          parts.push(b.text);
        }
      }
    }
    return parts.join("\n\n");
  }
  return "";
}

function parseConversations(data: unknown): ClaudeAiConversation[] {
  if (!Array.isArray(data)) return [];
  const conversations: ClaudeAiConversation[] = [];

  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const uuid = typeof rec.uuid === "string" ? rec.uuid : "";
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : "Untitled conversation";
    const createdAt = typeof rec.created_at === "string" ? rec.created_at : "";
    const updatedAt = typeof rec.updated_at === "string" ? rec.updated_at : "";
    const summary =
      typeof rec.summary === "string" && rec.summary.trim()
        ? rec.summary.trim()
        : undefined;

    const messages: ClaudeAiMessage[] = [];
    if (Array.isArray(rec.chat_messages)) {
      for (const m of rec.chat_messages) {
        if (!m || typeof m !== "object") continue;
        const msg = m as Record<string, unknown>;
        messages.push({
          sender: typeof msg.sender === "string" ? msg.sender : "unknown",
          text: extractMessageText(msg),
          createdAt: typeof msg.created_at === "string" ? msg.created_at : "",
        });
      }
    }

    conversations.push({ uuid, name, createdAt, updatedAt, summary, messages });
  }

  return conversations;
}

export function scanClaudeAiExport(exportPath: string): {
  claudeAiExport?: DiscoveredClaudeAiExport;
  warnings: MigrationWarning[];
} {
  const resolved = path.resolve(exportPath);
  const warnings: MigrationWarning[] = [];

  if (!exists(resolved)) {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: resolved,
      message: `Claude.ai export path not found: ${resolved}`,
    });
    return { warnings };
  }

  const fileContents = new Map<string, string>();

  if (isDirectory(resolved)) {
    for (const targetName of [
      "users.json",
      "memories.json",
      "projects.json",
      "conversations.json",
    ]) {
      const fullPath = path.join(resolved, targetName);
      if (exists(fullPath)) {
        try {
          fileContents.set(targetName, fs.readFileSync(fullPath, "utf8"));
        } catch {
          warnings.push({
            severity: "warn",
            category: "export",
            sourcePath: fullPath,
            message: `Could not read ${targetName} from export folder.`,
          });
        }
      }
    }
  } else if (resolved.toLowerCase().endsWith(".zip")) {
    let entries: Record<string, Uint8Array>;
    try {
      const buf = fs.readFileSync(resolved);
      entries = unzipSync(new Uint8Array(buf));
    } catch (err) {
      warnings.push({
        severity: "action-required",
        category: "export",
        sourcePath: resolved,
        message: `Failed to unzip Claude.ai export: ${err instanceof Error ? err.message : String(err)}`,
      });
      return { warnings };
    }

    const targets = new Set([
      "users.json",
      "memories.json",
      "projects.json",
      "conversations.json",
    ]);

    for (const [entryName, bytes] of Object.entries(entries)) {
      const safeRel = sanitizeZipEntryPath(entryName);
      if (!safeRel) {
        warnings.push({
          severity: "warn",
          category: "export",
          sourcePath: resolved,
          message: `Skipped unsafe zip entry path: ${entryName}`,
        });
        continue;
      }
      const base = path.posix.basename(safeRel);
      if (targets.has(base) && !fileContents.has(base)) {
        fileContents.set(base, decoder.decode(bytes));
      }
    }
  } else {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: resolved,
      message: `Unsupported export format: expected a .zip file or directory at ${resolved}.`,
    });
    return { warnings };
  }

  const usersRaw = fileContents.get("users.json");
  const memoriesRaw = fileContents.get("memories.json");
  const projectsRaw = fileContents.get("projects.json");
  const convsRaw = fileContents.get("conversations.json");

  const { conversationsMemory, projectMemories } = memoriesRaw
    ? parseMemories(safeJsonParse(memoriesRaw))
    : { conversationsMemory: undefined, projectMemories: {} };

  const claudeAiExport: DiscoveredClaudeAiExport = {
    sourcePath: resolved,
    user: usersRaw ? parseUsers(safeJsonParse(usersRaw)) : undefined,
    conversationsMemory,
    projectMemories,
    projects: projectsRaw ? parseProjects(safeJsonParse(projectsRaw)) : [],
    conversations: convsRaw ? parseConversations(safeJsonParse(convsRaw)) : [],
  };

  return { claudeAiExport, warnings };
}
