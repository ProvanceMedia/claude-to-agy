export type TargetKind = "agy" | "gemini-cli" | "both";
export type AgyLayout = "plugin" | "native";
export type SourceProduct =
  | "claude-code-global"
  | "claude-code-workspace"
  | "claude-desktop"
  | "claude-ai-export";

export type ArtifactCategory =
  | "instructions"
  | "rules"
  | "skills"
  | "commands"
  | "agents"
  | "mcp"
  | "permissions"
  | "hooks"
  | "memory"
  | "export";

export interface MigrationWarning {
  severity: "info" | "warn" | "action-required";
  category: ArtifactCategory | "general" | "plugins";
  sourcePath?: string;
  message: string;
  suggestion?: string;
}

export interface DiscoveredInstruction {
  scope: "global" | "workspace";
  sourcePath: string;
  content: string;
  byteSize: number;
  isLocal: boolean;
}

export interface DiscoveredRule {
  scope: "global" | "workspace";
  sourcePath: string;
  relativePath: string;
  name: string;
  pathsGlobs?: string[];
  description?: string;
  body: string;
}

export interface DiscoveredSkill {
  scope: "global" | "workspace";
  sourcePath: string;
  skillDir: string;
  name: string;
  frontmatter: Record<string, unknown>;
  body: string;
  extraFiles: string[];
}

export interface DiscoveredCommand {
  scope: "global" | "workspace";
  sourcePath: string;
  relativeName: string;
  description?: string;
  body: string;
}

export interface DiscoveredAgent {
  scope: "global" | "workspace";
  sourcePath: string;
  name: string;
  frontmatter: Record<string, unknown>;
  body: string;
}

export interface DiscoveredMcpServer {
  source: SourceProduct;
  scope: "global" | "workspace";
  sourcePath: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  raw: Record<string, unknown>;
}

export interface DiscoveredPermissionRule {
  scope: "global" | "workspace";
  sourcePath: string;
  bucket: "allow" | "deny" | "ask";
  raw: string;
}

export interface DiscoveredHook {
  scope: "global" | "workspace";
  sourcePath: string;
  event: string;
  matcher?: string;
  command?: string;
  args?: string[];
  type: string;
  timeout?: number;
  raw: Record<string, unknown>;
}

export type MemoryEntryType =
  | "user"
  | "feedback"
  | "project"
  | "reference"
  | "unknown";

export interface DiscoveredMemoryEntry {
  filename: string;
  sourcePath: string;
  name: string;
  description?: string;
  type: MemoryEntryType;
  body: string;
}

export interface DiscoveredAutoMemory {
  encodedDir: string;
  memoryDir: string;
  resolvedProjectPath?: string;
  isTempPath: boolean;
  indexContent?: string;
  entries: DiscoveredMemoryEntry[];
}

export interface DiscoveredClaudePlugin {
  name: string;
  sourcePath: string;
}

export interface ClaudeAiProjectDoc {
  uuid: string;
  fileName: string;
  content: string;
}

export interface ClaudeAiProject {
  uuid: string;
  name: string;
  description: string;
  promptTemplate: string;
  isStarterProject?: boolean;
  docs: ClaudeAiProjectDoc[];
}

export interface ClaudeAiMessage {
  sender: string;
  text: string;
  createdAt: string;
}

export interface ClaudeAiConversation {
  uuid: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  summary?: string;
  messages: ClaudeAiMessage[];
}

export interface ClaudeAiMemoryFile {
  path: string;
  content: string;
  updatedAt?: string;
}

export interface DiscoveredClaudeAiExport {
  sourcePath: string;
  user?: {
    fullName?: string;
    email?: string;
  };
  conversationsMemory?: string;
  projectMemories: Record<string, string>;
  memoryFiles?: ClaudeAiMemoryFile[];
  projects: ClaudeAiProject[];
  conversations: ClaudeAiConversation[];
}

export interface ScanOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  workspaceDir?: string;
  exportPath?: string;
  desktopConfigPath?: string;
  includeTempMemories?: boolean;
  sources?: SourceProduct[];
}

export interface ScanResult {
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
  claudeAiExport?: DiscoveredClaudeAiExport;
  warnings: MigrationWarning[];
  skippedTempMemoryCount: number;
}

export type PlannedActionKind = "create" | "update" | "merge-json" | "copy-dir";
export type TargetProduct = "agy" | "gemini-cli" | "archive";
export type JsonMergeStrategy =
  | "mcp-config"
  | "agy-hooks"
  | "agy-cli-settings"
  | "gemini-settings";

export interface PlannedFileAction {
  kind: PlannedActionKind;
  targetPath: string;
  targetProduct: TargetProduct;
  category: ArtifactCategory | "general";
  description: string;
  content?: string;
  sourceDir?: string;
  sensitive?: boolean;
  executable?: boolean;
  jsonPayload?: Record<string, unknown>;
  mergeStrategy?: JsonMergeStrategy;
  managedBlock?: {
    markerId: string;
    content: string;
  };
  overwrite?: boolean;
}

export interface PermissionChecklist {
  allow: string[];
  ask: string[];
  deny: string[];
}

export interface MigrationPlan {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
  agyAppPermissionChecklist: PermissionChecklist;
  summary: Record<string, number>;
}

export interface MigrateOptions {
  target: TargetKind;
  layout: AgyLayout;
  pluginName: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  workspaceDir?: string;
  archiveDir?: string;
  wrapSse?: boolean;
  useEnvVars?: boolean;
  splitLargeRules?: boolean;
  hookShim?: boolean;
  force?: boolean;
  categories?: ArtifactCategory[];
  migrateAllProjectMemories?: boolean;
}

export interface BackedUpFile {
  originalPath: string;
  backupPath: string;
}

export interface RunManifest {
  runId: string;
  createdAt: string;
  options: Partial<MigrateOptions>;
  createdFiles: string[];
  backedUpFiles: BackedUpFile[];
}

export interface ExecutionResult {
  runId: string;
  manifestPath: string;
  appliedCount: number;
  warnings: MigrationWarning[];
}
