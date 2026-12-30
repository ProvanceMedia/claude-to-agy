import fs from "node:fs";
import path from "node:path";
import type { MigrateOptions, RunManifest } from "../types.js";
import { ensureDir, exists, readJsonSafe, writeFileAtomic } from "./fs.js";

export function createRunId(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, "-");
  return `run-${iso}`;
}

export class BackupManager {
  readonly runId: string;
  readonly runDir: string;
  readonly manifestPath: string;
  readonly manifest: RunManifest;
  private readonly backedUpSet = new Set<string>();
  private readonly createdSet = new Set<string>();

  constructor(backupRootDir: string, options: Partial<MigrateOptions>, runId?: string) {
    this.runId = runId ?? createRunId();
    this.runDir = path.join(backupRootDir, this.runId);
    this.manifestPath = path.join(this.runDir, "manifest.json");
    ensureDir(this.runDir);

    this.manifest = {
      runId: this.runId,
      createdAt: new Date().toISOString(),
      options: {
        target: options.target,
        layout: options.layout,
        pluginName: options.pluginName,
        workspaceDir: options.workspaceDir,
        wrapSse: options.wrapSse,
        useEnvVars: options.useEnvVars,
        splitLargeRules: options.splitLargeRules,
        hookShim: options.hookShim,
      },
      createdFiles: [],
      backedUpFiles: [],
    };
  }

  recordBeforeWrite(targetPath: string): void {
    const resolved = path.resolve(targetPath);
    if (this.backedUpSet.has(resolved) || this.createdSet.has(resolved)) {
      return;
    }

    if (exists(resolved)) {
      const backupFileName = `${this.manifest.backedUpFiles.length}-${path.basename(resolved)}`;
      const backupPath = path.join(this.runDir, "backups", backupFileName);
      ensureDir(path.dirname(backupPath));
      fs.copyFileSync(resolved, backupPath);
      this.manifest.backedUpFiles.push({
        originalPath: resolved,
        backupPath,
      });
      this.backedUpSet.add(resolved);
    } else {
      this.manifest.createdFiles.push(resolved);
      this.createdSet.add(resolved);
    }
  }

  save(): string {
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2) + "\n", {
      mode: 0o600,
    });
    return this.manifestPath;
  }
}

export function listRuns(backupRootDir: string): RunManifest[] {
  if (!exists(backupRootDir)) {
    return [];
  }
  const entries = fs.readdirSync(backupRootDir, { withFileTypes: true });
  const runs: RunManifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(backupRootDir, entry.name, "manifest.json");
    const manifest = readJsonSafe<RunManifest>(manifestPath);
    if (manifest) {
      runs.push(manifest);
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface RollbackResult {
  runId: string;
  restoredFiles: string[];
  removedFiles: string[];
}

export function rollbackRun(
  backupRootDir: string,
  runId?: string,
): RollbackResult {
  const runs = listRuns(backupRootDir);
  if (runs.length === 0) {
    throw new Error(`No migration runs found in ${backupRootDir}`);
  }

  const target = runId ? runs.find((r) => r.runId === runId) : runs[0];
  if (!target) {
    throw new Error(`Migration run '${runId}' not found in ${backupRootDir}`);
  }

  const restoredFiles: string[] = [];
  const removedFiles: string[] = [];
  const candidateEmptyDirs = new Set<string>();

  for (const entry of target.backedUpFiles) {
    if (exists(entry.backupPath)) {
      ensureDir(path.dirname(entry.originalPath));
      fs.copyFileSync(entry.backupPath, entry.originalPath);
      restoredFiles.push(entry.originalPath);
    }
  }

  for (const filePath of [...target.createdFiles].reverse()) {
    if (exists(filePath)) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          fs.unlinkSync(filePath);
          removedFiles.push(filePath);
          candidateEmptyDirs.add(path.dirname(filePath));
        }
      } catch {
        // Ignore already removed files
      }
    }
  }

  // Clean up empty newly-created directories bottom-up
  const sortedDirs = Array.from(candidateEmptyDirs).sort(
    (a, b) => b.length - a.length,
  );
  for (const dir of sortedDirs) {
    removeEmptyDirsUpward(dir, 6);
  }

  // Remove the run directory once rolled back
  const runDir = path.join(backupRootDir, target.runId);
  try {
    fs.rmSync(runDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }

  return {
    runId: target.runId,
    restoredFiles,
    removedFiles,
  };
}

function removeEmptyDirsUpward(dirPath: string, maxDepth: number): void {
  let current = dirPath;
  for (let i = 0; i < maxDepth; i++) {
    try {
      const contents = fs.readdirSync(current);
      if (contents.length > 0) return;
      fs.rmdirSync(current);
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    } catch {
      return;
    }
  }
}
