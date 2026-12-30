import fs from "node:fs";
import path from "node:path";
import type {
  ExecutionResult,
  MigrateOptions,
  MigrationPlan,
  MigrationWarning,
  PlannedFileAction,
} from "./types.js";
import { BackupManager } from "./utils/backup.js";
import {
  ensureDir,
  exists,
  readJsonSafe,
  readTextSafe,
  writeFileAtomic,
} from "./utils/fs.js";
import {
  mergeJsonWithStrategy,
  upsertManagedMarkdownBlock,
} from "./utils/merge.js";
import { getPlatformPaths } from "./utils/paths.js";

function filesIdentical(a: string, b: string): boolean {
  try {
    const statA = fs.statSync(a);
    const statB = fs.statSync(b);
    if (statA.size !== statB.size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

function copyDirWithBackup(
  srcDir: string,
  destDir: string,
  backup: BackupManager,
): number {
  let count = 0;
  ensureDir(destDir);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += copyDirWithBackup(srcPath, destPath, backup);
    } else if (entry.isFile()) {
      if (exists(destPath) && filesIdentical(srcPath, destPath)) {
        continue;
      }
      backup.recordBeforeWrite(destPath);
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

function applyAction(
  action: PlannedFileAction,
  backup: BackupManager,
  force: boolean,
): boolean {
  if (action.kind === "copy-dir" && action.sourceDir) {
    return copyDirWithBackup(action.sourceDir, action.targetPath, backup) > 0;
  }

  if (action.kind === "create") {
    const nextContent = action.content ?? "";
    if (exists(action.targetPath)) {
      const existing = readTextSafe(action.targetPath);
      if (existing === nextContent) {
        return false;
      }
    }
    backup.recordBeforeWrite(action.targetPath);
    const mode = action.executable ? 0o755 : action.sensitive ? 0o600 : undefined;
    writeFileAtomic(action.targetPath, nextContent, { mode });
    return true;
  }

  if (action.kind === "update" && action.managedBlock) {
    const existing = readTextSafe(action.targetPath) ?? "";
    const next = upsertManagedMarkdownBlock(
      existing,
      action.managedBlock.markerId,
      action.managedBlock.content,
    );
    if (next === existing) {
      return false;
    }
    backup.recordBeforeWrite(action.targetPath);
    writeFileAtomic(action.targetPath, next);
    return true;
  }

  if (action.kind === "merge-json" && action.jsonPayload && action.mergeStrategy) {
    const existing =
      readJsonSafe<Record<string, unknown>>(action.targetPath) ?? {};
    const merged = mergeJsonWithStrategy(
      existing,
      action.jsonPayload,
      action.mergeStrategy,
      force,
    );
    const nextText = JSON.stringify(merged, null, 2) + "\n";
    const existingText = exists(action.targetPath)
      ? readTextSafe(action.targetPath)
      : null;
    if (existingText === nextText) {
      return false;
    }
    backup.recordBeforeWrite(action.targetPath);
    writeFileAtomic(action.targetPath, nextText, {
      mode: action.sensitive ? 0o600 : undefined,
    });
    return true;
  }

  return false;
}

export function executeMigrationPlan(
  plan: MigrationPlan,
  options: MigrateOptions,
): ExecutionResult {
  const paths = getPlatformPaths({
    homeDir: options.homeDir,
    platform: options.platform,
    archiveDir: options.archiveDir,
  });

  const backup = new BackupManager(paths.backupRootDir, options);
  const warnings: MigrationWarning[] = [...plan.warnings];
  let appliedCount = 0;

  for (const action of plan.actions) {
    const changed = applyAction(action, backup, Boolean(options.force));
    if (changed) appliedCount += 1;
  }

  const manifestPath = backup.save();
  return {
    runId: backup.runId,
    manifestPath,
    appliedCount,
    warnings,
  };
}
