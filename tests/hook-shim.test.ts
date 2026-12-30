import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_HOOK_SHIM_SOURCE } from "../src/shims/claude-hook-shim.js";

const tempDirs: string[] = [];

function setupShim(): { dir: string; shimPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c2a-shim-"));
  tempDirs.push(dir);
  const shimPath = path.join(dir, "claude-hook-shim.mjs");
  fs.writeFileSync(shimPath, CLAUDE_HOOK_SHIM_SOURCE, { mode: 0o755 });
  return { dir, shimPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("claude-hook-shim", () => {
  it("converts PreToolUse exit code 2 to AGY deny decision", () => {
    const { dir, shimPath } = setupShim();
    const hookScript = path.join(dir, "block.mjs");
    fs.writeFileSync(
      hookScript,
      `process.stderr.write("Blocked dangerous rm\\n");\nprocess.exit(2);\n`,
    );

    const res = spawnSync("node", [shimPath, "--", "node", hookScript], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "conv-1",
        cwd: dir,
        toolCall: { name: "run_command", args: { CommandLine: "rm -rf /" } },
      }),
      encoding: "utf8",
    });

    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      decision: "deny",
      reason: "Blocked dangerous rm",
    });
  });

  it("converts JSON hookSpecificOutput.permissionDecision deny to AGY deny", () => {
    const { dir, shimPath } = setupShim();
    const hookScript = path.join(dir, "json-deny.mjs");
    fs.writeFileSync(
      hookScript,
      `console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "Policy block" } }));`,
    );

    const res = spawnSync("node", [shimPath, "--", "node", hookScript], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: dir,
        toolCall: { name: "run_command", args: { CommandLine: "curl bad" } },
      }),
      encoding: "utf8",
    });

    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      decision: "deny",
      reason: "Policy block",
    });
  });

  it("maps AGY toolCall to Claude snake_case stdin and allows on exit 0", () => {
    const { dir, shimPath } = setupShim();
    const capturePath = path.join(dir, "captured.json");
    const hookScript = path.join(dir, "capture.mjs");
    fs.writeFileSync(
      hookScript,
      `import fs from "node:fs"; const data = fs.readFileSync(0, "utf8"); fs.writeFileSync(${JSON.stringify(capturePath)}, data);`,
    );

    const res = spawnSync("node", [shimPath, "--", "node", hookScript], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "conv-42",
        cwd: dir,
        toolCall: { name: "run_command", args: { CommandLine: "npm test" } },
      }),
      encoding: "utf8",
    });

    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ decision: "allow" });
    const captured = JSON.parse(fs.readFileSync(capturePath, "utf8"));
    expect(captured.session_id).toBe("conv-42");
    expect(captured.tool_name).toBe("Bash");
    expect(captured.tool_input.command).toBe("npm test");
  });

  it("converts SessionStart stdout text into AGY injectSteps systemMessage", () => {
    const { dir, shimPath } = setupShim();
    const res = spawnSync("node", [shimPath, "--", "echo", "Welcome from Claude hook"], {
      input: JSON.stringify({
        hookEventName: "SessionStart",
        cwd: dir,
      }),
      encoding: "utf8",
    });

    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: "Welcome from Claude hook",
          },
        },
      ],
    });
  });
});
