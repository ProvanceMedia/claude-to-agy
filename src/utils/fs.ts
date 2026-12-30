import fs from "node:fs";
import path from "node:path";

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function exists(targetPath: string): boolean {
  try {
    fs.accessSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function isDirectory(targetPath: string): boolean {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

export function readTextSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function readJsonSafe<T = unknown>(filePath: string): T | null {
  const raw = readTextSafe(filePath);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeFileAtomic(
  filePath: string,
  content: string,
  options?: { mode?: number },
): void {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`,
  );
  fs.writeFileSync(tmpPath, content, {
    encoding: "utf8",
    mode: options?.mode,
  });
  if (options?.mode !== undefined) {
    try {
      fs.chmodSync(tmpPath, options.mode);
    } catch {
      // Ignore chmod errors on unsupported filesystems
    }
  }
  fs.renameSync(tmpPath, filePath);
  if (options?.mode !== undefined) {
    try {
      fs.chmodSync(filePath, options.mode);
    } catch {
      // Ignore chmod errors on unsupported filesystems
    }
  }
}

export function listFilesRecursive(
  dirPath: string,
  baseDir: string = dirPath,
): string[] {
  const results: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, fullPath));
    }
  }
  return results.sort();
}

export function copyDirRecursive(srcDir: string, destDir: string): string[] {
  const createdFiles: string[] = [];
  ensureDir(destDir);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      createdFiles.push(...copyDirRecursive(srcPath, destPath));
    } else if (entry.isFile()) {
      if (!exists(destPath)) {
        createdFiles.push(destPath);
      }
      fs.copyFileSync(srcPath, destPath);
    }
  }
  return createdFiles;
}
