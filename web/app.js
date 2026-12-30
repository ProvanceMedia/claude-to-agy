import * as fflate from "./vendor/fflate.js";
import { convertExportInBrowser } from "./converter.js";

const state = {
  exportBytes: null,
  desktopText: null,
  lastZipBytes: null,
};

const exportDrop = document.getElementById("export-drop");
const exportInput = document.getElementById("export-input");
const exportStatus = document.getElementById("export-status");

const desktopDrop = document.getElementById("desktop-drop");
const desktopInput = document.getElementById("desktop-input");
const desktopStatus = document.getElementById("desktop-status");

const previewCard = document.getElementById("preview-card");
const previewStats = document.getElementById("preview-stats");
const previewWarnings = document.getElementById("preview-warnings");
const downloadBtn = document.getElementById("download-btn");

const optWrapSse = document.getElementById("opt-wrap-sse");
const optUseEnv = document.getElementById("opt-use-env");
const optPluginName = document.getElementById("opt-plugin-name");

function getTarget() {
  const checked = document.querySelector('input[name="target"]:checked');
  return checked ? checked.value : "both";
}

function renderStat(label, value) {
  const div = document.createElement("div");
  div.className = "stat";
  const val = document.createElement("div");
  val.className = "stat-value";
  val.textContent = String(value);
  const lab = document.createElement("div");
  lab.className = "stat-label";
  lab.textContent = label;
  div.append(val, lab);
  return div;
}

function refresh() {
  if (!state.exportBytes && !state.desktopText) {
    previewCard.hidden = true;
    state.lastZipBytes = null;
    return;
  }

  try {
    const result = convertExportInBrowser(
      {
        claudeExportZipBytes: state.exportBytes,
        claudeDesktopJsonText: state.desktopText,
        target: getTarget(),
        wrapSse: optWrapSse.checked,
        useEnvVars: optUseEnv.checked,
        pluginName: optPluginName.value || "migrated-claude",
      },
      fflate,
    );

    state.lastZipBytes = result.zipBytes;
    previewStats.replaceChildren(
      renderStat("Global Memory", result.preview.hasMemory ? "Yes" : "No"),
      renderStat("Projects", result.preview.projectCount),
      renderStat("Project Docs", result.preview.docCount),
      renderStat("Conversations", result.preview.conversationCount),
      renderStat("MCP Servers", result.preview.mcpServers.length),
      renderStat("Output Files", result.preview.fileCount),
    );

    previewWarnings.replaceChildren();
    for (const w of result.warnings) {
      const li = document.createElement("li");
      li.textContent = w;
      previewWarnings.append(li);
    }

    previewCard.hidden = false;
  } catch (err) {
    previewWarnings.replaceChildren();
    const li = document.createElement("li");
    li.textContent = `Conversion error: ${err instanceof Error ? err.message : String(err)}`;
    previewWarnings.append(li);
    previewCard.hidden = false;
  }
}

function wireDropzone(dropEl, inputEl, onFile) {
  inputEl.addEventListener("change", async () => {
    const file = inputEl.files && inputEl.files[0];
    if (file) await onFile(file);
  });
  dropEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropEl.classList.add("dragging");
  });
  dropEl.addEventListener("dragleave", () => {
    dropEl.classList.remove("dragging");
  });
  dropEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropEl.classList.remove("dragging");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await onFile(file);
  });
}

wireDropzone(exportDrop, exportInput, async (file) => {
  const buf = await file.arrayBuffer();
  state.exportBytes = new Uint8Array(buf);
  exportStatus.textContent = `Loaded: ${file.name} (${Math.round(file.size / 1024)} KB)`;
  refresh();
});

wireDropzone(desktopDrop, desktopInput, async (file) => {
  state.desktopText = await file.text();
  desktopStatus.textContent = `Loaded: ${file.name}`;
  refresh();
});

document.querySelectorAll('input[name="target"]').forEach((el) => {
  el.addEventListener("change", refresh);
});
optWrapSse.addEventListener("change", refresh);
optUseEnv.addEventListener("change", refresh);
optPluginName.addEventListener("input", refresh);

downloadBtn.addEventListener("click", () => {
  if (!state.lastZipBytes) return;
  const blob = new Blob([state.lastZipBytes], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${optPluginName.value || "migrated-claude"}-pack.zip`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

document.querySelectorAll(".copy-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const id = btn.getAttribute("data-copy");
    const el = id ? document.getElementById(id) : null;
    if (!el) return;
    await navigator.clipboard.writeText(el.textContent || "");
    const orig = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => {
      btn.textContent = orig;
    }, 1500);
  });
});
