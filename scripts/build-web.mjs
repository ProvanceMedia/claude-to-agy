import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const src = path.join(root, "node_modules", "fflate", "esm", "browser.js");
const destDir = path.join(root, "web", "vendor");
const dest = path.join(destDir, "fflate.js");

if (!fs.existsSync(src)) {
  throw new Error(`Could not find fflate browser ESM bundle at ${src}`);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(src, dest);
process.stdout.write(`Copied ${path.relative(root, src)} -> ${path.relative(root, dest)}\n`);
