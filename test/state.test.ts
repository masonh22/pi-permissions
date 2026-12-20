import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createPermissionsState, type PermissionsState } from "../extensions/state.ts";

const CONFIG = {
  mode: "read",
  modes: {
    read: { default: "ask", tools: {} },
    write: { default: "allow", tools: {} },
  },
  groups: {
    slack: { tools: ["mcp__slack__*"], default: "read" },
  },
};

function withConfig(config: unknown, run: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-state-test-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  fs.writeFileSync(path.join(dir, "permissions.json"), JSON.stringify(config));
  try {
    run(dir);
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

interface SessionHarness {
  state: PermissionsState;
  ctx: ExtensionContext;
}

function createSession(cwd: string = process.cwd()): SessionHarness {
  const state = createPermissionsState();
  const ctx = {
    hasUI: true,
    mode: "rpc",
    cwd,
    ui: {
      notify() {},
      setStatus() {},
      async select() {
        return "Allow";
      },
      async custom() {
        throw new Error("unexpected custom UI in test");
      },
    },
  } as unknown as ExtensionContext;
  return { state, ctx };
}

test("all sessions share one process permission state", () => {
  withConfig(CONFIG, () => {
    const root = createSession();
    const child = createSession();
    try {
      root.state.startSession(root.ctx);
      root.state.setMode("write", root.ctx, false);
      root.state.setGroupLevel("slack", "full", root.ctx, false);

      child.state.startSession(child.ctx);
      assert.equal(child.state.activeMode, "write");
      assert.equal(child.state.groupLevels.slack, "full");

      child.state.setMode("read", child.ctx, false);
      child.state.setGroupLevel("slack", "deny", child.ctx, false);
      assert.equal(root.state.activeMode, "read");
      assert.equal(root.state.groupLevels.slack, "deny");
    } finally {
      child.state.shutdownSession();
      root.state.shutdownSession();
    }
  });
});

test("saveAlwaysAllowRule writes the requested mode, not the active mode", () => {
  withConfig(CONFIG, (dir) => {
    const projectDir = path.join(dir, "project");
    fs.mkdirSync(projectDir);
    const session = createSession(projectDir);
    session.state.startSession(session.ctx);
    try {
      session.state.setMode("write", session.ctx, false);
      const result = session.state.saveAlwaysAllowRule(
        session.ctx,
        "read",
        "bash",
        "^npm test$",
      );
      assert.deepEqual(result, { ok: true });
      const parsed = JSON.parse(
        fs.readFileSync(path.join(projectDir, ".pi", "permissions.json"), "utf8"),
      );
      assert.equal(parsed.modes.read.tools.bash.args[0].regex, "^npm test$");
      assert.equal(parsed.modes.write, undefined);
    } finally {
      session.state.shutdownSession();
    }
  });
});

test("state stays shared while any session is active and resets after the last shutdown", () => {
  withConfig(CONFIG, () => {
    const root = createSession();
    const child = createSession();
    try {
      root.state.startSession(root.ctx);
      root.state.setMode("write", root.ctx, false);
      root.state.setGroupLevel("slack", "full", root.ctx, false);

      child.state.startSession(child.ctx);
      root.state.shutdownSession();
      assert.equal(child.state.activeMode, "write");
      assert.equal(child.state.groupLevels.slack, "full");

      const nextRoot = createSession();
      nextRoot.state.startSession(nextRoot.ctx);
      assert.equal(nextRoot.state.activeMode, "write");
      assert.equal(nextRoot.state.groupLevels.slack, "full");

      child.state.shutdownSession();
      nextRoot.state.shutdownSession();

      const freshRoot = createSession();
      freshRoot.state.startSession(freshRoot.ctx);
      assert.equal(freshRoot.state.activeMode, "read");
      assert.equal(freshRoot.state.groupLevels.slack, "read");
      freshRoot.state.shutdownSession();
    } finally {
      child.state.shutdownSession();
      root.state.shutdownSession();
    }
  });
});
