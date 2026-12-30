import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import type {
  ClaudeAiConversation,
  ClaudeAiMemoryFile,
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
  memoryFiles: ClaudeAiMemoryFile[];
} {
  const projectMemories: Record<string, string> = {};
  const memoryFiles: ClaudeAiMemoryFile[] = [];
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
    if (Array.isArray(rec.memory_files)) {
      for (const mf of rec.memory_files) {
        if (!mf || typeof mf !== "object") continue;
        const m = mf as Record<string, unknown>;
        const mfPath = typeof m.path === "string" ? m.path.trim() : "";
        const content = typeof m.content === "string" ? m.content : "";
        if (!mfPath || !content.trim()) continue;
        memoryFiles.push({
          path: mfPath,
          content,
          updatedAt: typeof m.updated_at === "string" ? m.updated_at : undefined,
        });
      }
    }
  }

  return { conversationsMemory, projectMemories, memoryFiles };
}

function parseProjects(data: unknown): ClaudeAiProject[] {
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? [data]
      : [];
  const projects: ClaudeAiProject[] = [];

  for (const item of items) {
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
    const isStarterProject = Boolean(rec.is_starter_project);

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

    projects.push({ uuid, name, description, promptTemplate, isStarterProject, docs });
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
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? [data]
      : [];
  const conversations: ClaudeAiConversation[] = [];

  for (const item of items) {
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

const TARGET_JSON_FILES = new Set([
  "users.json",
  "memories.json",
  "projects.json",
  "conversations.json",
]);

interface ManifestDataFile {
  category?: string;
  filename?: string;
}

interface ManifestFile {
  data_files?: ManifestDataFile[];
}

function mergeJsonChunks(
  target: Map<string, string[]>,
  fileName: string,
  raw: string,
): void {
  const list = target.get(fileName) ?? [];
  list.push(raw);
  target.set(fileName, list);
}

function classifyExportJsonEntry(safeRel: string): string | null {
  const base = path.posix.basename(safeRel);
  if (TARGET_JSON_FILES.has(base)) {
    return base;
  }
  if (/(?:^|\/)memories\/[^/]+\.json$/i.test(safeRel)) return "memories.json";
  if (/(?:^|\/)projects\/[^/]+\.json$/i.test(safeRel)) return "projects.json";
  if (/(?:^|\/)conversations\/[^/]+\.json$/i.test(safeRel)) return "conversations.json";
  if (/(?:^|\/)users\/[^/]+\.json$/i.test(safeRel)) return "users.json";
  return null;
}

function readZipIntoChunks(
  zipPath: string,
  chunks: Map<string, string[]>,
  warnings: MigrationWarning[],
): boolean {
  let entries: Record<string, Uint8Array>;
  try {
    const buf = fs.readFileSync(zipPath);
    entries = unzipSync(new Uint8Array(buf));
  } catch (err) {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: zipPath,
      message: `Failed to unzip Claude.ai export: ${err instanceof Error ? err.message : String(err)}`,
    });
    return false;
  }

  for (const [entryName, bytes] of Object.entries(entries)) {
    const safeRel = sanitizeZipEntryPath(entryName);
    if (!safeRel) {
      warnings.push({
        severity: "warn",
        category: "export",
        sourcePath: zipPath,
        message: `Skipped unsafe zip entry path: ${entryName}`,
      });
      continue;
    }
    const bucket = classifyExportJsonEntry(safeRel);
    if (bucket) {
      mergeJsonChunks(chunks, bucket, decoder.decode(bytes));
    }
  }
  return true;
}

function inspectManifestFile(
  manifestPath: string,
  chunks: Map<string, string[]>,
  warnings: MigrationWarning[],
): void {
  let parsed: ManifestFile | null = null;
  try {
    parsed = safeJsonParse(fs.readFileSync(manifestPath, "utf8")) as ManifestFile | null;
  } catch {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: manifestPath,
      message: `Could not read Claude.ai manifest file: ${manifestPath}`,
    });
    return;
  }

  if (!parsed || !Array.isArray(parsed.data_files)) {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: manifestPath,
      message: `Invalid Claude.ai manifest file (missing data_files array): ${manifestPath}`,
    });
    return;
  }

  const baseDir = path.dirname(manifestPath);
  const missingImportant: string[] = [];

  for (const entry of parsed.data_files) {
    if (!entry || typeof entry.filename !== "string") continue;
    const safeName = path.basename(entry.filename);
    const zipPath = path.join(baseDir, safeName);
    if (exists(zipPath)) {
      readZipIntoChunks(zipPath, chunks, warnings);
    } else if (entry.category === "memories" || entry.category === "projects") {
      missingImportant.push(safeName);
    }
  }

  if (missingImportant.length > 0) {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: manifestPath,
      message: `Missing Claude.ai export zip file(s) alongside manifest: ${missingImportant.join(", ")}.`,
      suggestion: `Download ${missingImportant.join(" and ")} in your browser while logged in to claude.ai and save them in ${baseDir}, then re-run.`,
    });
  }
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

  const chunks = new Map<string, string[]>();

  if (isDirectory(resolved)) {
    for (const targetName of TARGET_JSON_FILES) {
      const fullPath = path.join(resolved, targetName);
      if (exists(fullPath)) {
        try {
          mergeJsonChunks(chunks, targetName, fs.readFileSync(fullPath, "utf8"));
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

    let dirEntries: string[] = [];
    try {
      dirEntries = fs.readdirSync(resolved).sort();
    } catch {
      warnings.push({
        severity: "warn",
        category: "export",
        sourcePath: resolved,
        message: `Could not list files in export folder: ${resolved}`,
      });
    }

    const zipFiles = dirEntries.filter((name) =>
      name.toLowerCase().endsWith(".zip"),
    );
    for (const zipName of zipFiles) {
      readZipIntoChunks(path.join(resolved, zipName), chunks, warnings);
    }

    if (zipFiles.length === 0) {
      const manifestName = dirEntries.find(
        (name) =>
          name.toLowerCase().startsWith("manifest-") &&
          name.toLowerCase().endsWith(".json"),
      );
      if (manifestName) {
        inspectManifestFile(path.join(resolved, manifestName), chunks, warnings);
      }
    }
  } else if (resolved.toLowerCase().endsWith(".zip")) {
    if (!readZipIntoChunks(resolved, chunks, warnings)) {
      return { warnings };
    }
  } else if (resolved.toLowerCase().endsWith(".json")) {
    inspectManifestFile(resolved, chunks, warnings);
  } else {
    warnings.push({
      severity: "action-required",
      category: "export",
      sourcePath: resolved,
      message: `Unsupported export format: expected a .zip file, a directory, or a manifest-*.json file at ${resolved}.`,
    });
    return { warnings };
  }

  let user: DiscoveredClaudeAiExport["user"];
  for (const raw of chunks.get("users.json") ?? []) {
    const parsedUser = parseUsers(safeJsonParse(raw));
    if (parsedUser && !user) {
      user = parsedUser;
    }
  }

  let conversationsMemory: string | undefined;
  const projectMemories: Record<string, string> = {};
  const memoryFiles: ClaudeAiMemoryFile[] = [];
  for (const raw of chunks.get("memories.json") ?? []) {
    const parsed = parseMemories(safeJsonParse(raw));
    if (parsed.conversationsMemory) {
      conversationsMemory = conversationsMemory
        ? `${conversationsMemory}\n\n${parsed.conversationsMemory}`
        : parsed.conversationsMemory;
    }
    Object.assign(projectMemories, parsed.projectMemories);
    memoryFiles.push(...parsed.memoryFiles);
  }

  const projects: ClaudeAiProject[] = [];
  for (const raw of chunks.get("projects.json") ?? []) {
    projects.push(...parseProjects(safeJsonParse(raw)));
  }

  const conversations: ClaudeAiConversation[] = [];
  for (const raw of chunks.get("conversations.json") ?? []) {
    conversations.push(...parseConversations(safeJsonParse(raw)));
  }

  const claudeAiExport: DiscoveredClaudeAiExport = {
    sourcePath: resolved,
    user,
    conversationsMemory,
    projectMemories,
    ...(memoryFiles.length > 0 ? { memoryFiles } : {}),
    projects,
    conversations,
  };

  return { claudeAiExport, warnings };
}
