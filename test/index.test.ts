import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import permissionsExtension from "../extensions/index.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function createHarness(): { call: (name: string, event: unknown, ctx: unknown) => Promise<unknown> } {
  const handlers = new Map<string, Handler>();
  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
      return () => {};
    },
    registerShortcut() {
      return () => {};
    },
    registerCommand() {
      return () => {};
    },
    registerEntryRenderer() {
      return () => {};
    },
    appendEntry() {},
  };
  permissionsExtension(pi as never);
  return {
    async call(name, event, ctx) {
      const handler = handlers.get(name);
      assert.ok(handler !== undefined, `missing handler ${name}`);
      return await handler(event, ctx);
    },
  };
}

interface SessionOptions {
  config?: unknown;
  hasUI?: boolean;
  selections?: string[];
  sessionName?: string;
}

interface Session {
  cwd: string;
  prompts: string[];
  choices: string[][];
  notifications: string[];
  callBash(command: string): Promise<unknown>;
}

function createContext(
  cwd: string,
  options: SessionOptions,
  prompts: string[],
  choices: string[][],
  notifications: string[],
) {
  const selections = [...(options.selections ?? ["Allow"])];
  return {
    hasUI: options.hasUI ?? true,
    mode: "rpc",
    cwd,
    ui: {
      notify(message: string) {
        notifications.push(message);
      },
      setStatus() {},
      async select(message: string, items: string[]) {
        prompts.push(message);
        choices.push([...items]);
        return selections.shift();
      },
      async custom() {
        throw new Error("unexpected custom UI in test");
      },
    },
    sessionManager: {
      ...(options.sessionName === undefined
        ? {}
        : { getSessionName: () => options.sessionName }),
    },
  };
}

async function withSession(
  options: SessionOptions,
  run: (session: Session) => Promise<void>,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-index-test-"));
  const agentDir = path.join(dir, "agent");
  const cwd = path.join(dir, "project");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(cwd);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  if (options.config !== undefined) {
    fs.writeFileSync(path.join(agentDir, "permissions.json"), JSON.stringify(options.config));
  }

  const prompts: string[] = [];
  const choices: string[][] = [];
  const notifications: string[] = [];
  const ctx = createContext(cwd, options, prompts, choices, notifications);
  const harness = createHarness();
  let started = false;
  try {
    await harness.call("session_start", {}, ctx);
    started = true;
    await run({
      cwd,
      prompts,
      choices,
      notifications,
      callBash: (command: string) =>
        harness.call(
          "tool_call",
          { type: "tool_call", toolName: "bash", toolCallId: "1", input: { command } },
          ctx,
        ),
    });
  } finally {
    if (started) {
      await harness.call("session_shutdown", {}, ctx);
    }
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runToolCall(
  config: unknown,
  command: string,
  options: {
    hasUI?: boolean;
    selectResult?: string;
    sessionName?: string;
  } = {},
): Promise<{ result: unknown; prompts: string[] }> {
  let result: unknown;
  let prompts: string[] = [];
  await withSession(
    {
      config,
      hasUI: options.hasUI,
      selections: [options.selectResult ?? "Allow"],
      sessionName: options.sessionName,
    },
    async (session) => {
      result = await session.callBash(command);
      prompts = session.prompts;
    },
  );
  return { result, prompts };
}

function bashArg(regex: string, policy: "allow" | "deny" | "ask") {
  return { path: "command", regex, policy };
}

function modeConfig(bash: Record<string, unknown>, groups?: Record<string, unknown>): unknown {
  return {
    mode: "read",
    modes: {
      // No "base", so this read replaces the built-in read and only the
      // bash rules a test supplies apply.
      read: { default: "ask", tools: { bash: { policy: "ask", ...bash } } },
    },
    ...(groups === undefined ? {} : { groups }),
  };
}

test("allows a command that matches a command rule", async () => {
  const { result, prompts } = await runToolCall(
    modeConfig({ args: [bashArg("^cat\\b", "allow")] }),
    "cat file",
  );
  assert.equal(result, undefined);
  assert.equal(prompts.length, 0);
});

test("blocks a denied split command before prompting", async () => {
  const { result, prompts } = await runToolCall(
    modeConfig({
      args: [bashArg("^cat\\b", "allow"), bashArg("^rm\\b", "deny")],
    }),
    "cat file && rm -rf /tmp/x",
  );
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] The permissions policy denied this 'bash' call (mode: read, rule: bash:command:^rm\\b). The call was not executed.",
  );
  assert.equal(prompts.length, 0);
});

test("a guard ask suppresses child asks", async () => {
  const { result, prompts } = await runToolCall(
    modeConfig({
      args: [bashArg("^cat\\b", "allow")],
      guards: [{ regex: ".*", path: "command", policy: "ask" }],
    }),
    "cat a; cat b",
  );
  assert.equal(result, undefined);
  assert.equal(prompts.length, 1);
});

test("an incomplete split asks for the whole line", async () => {
  const { result, prompts } = await runToolCall(
    modeConfig({ args: [bashArg("^cat\\b", "allow")] }),
    "if then",
  );
  assert.equal(result, undefined);
  assert.equal(prompts.length, 1);
});

test("a group guard applies to a claim and its split calls", async () => {
  const { result, prompts } = await runToolCall(
    {
      mode: "read",
      modes: {
        read: {
          default: "ask",
          tools: { bash: { policy: "allow" } },
        },
      },
      groups: {
        shell: {
          tools: ["bash"],
          default: "full",
          guards: [{ regex: "\\|\\s*(?:sudo\\s+)?sh\\b", path: "command", policy: "deny" }],
        },
      },
    },
    "cat a | sudo sh",
  );
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] The permissions policy denied this 'bash' call (mode: read, rule: bash:guard:command:\\|\\s*(?:sudo\\s+)?sh\\b). The call was not executed. The rule fired on: \"| sudo sh\".",
  );
  assert.equal(prompts.length, 0);
});

test("a group denial labels the rule with the tool name", async () => {
  const { result } = await runToolCall(
    {
      mode: "read",
      modes: { read: { default: "allow", tools: {} } },
      groups: { shell: { tools: ["bash"], default: "deny" } },
    },
    "echo hi",
  );
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] The permissions policy denied this 'bash' call (mode: read, rule: bash). The call was not executed.",
  );
});

test("a group argument denial labels the rule like a mode argument rule", async () => {
  const { result } = await runToolCall(
    {
      mode: "read",
      modes: { read: { default: "allow", tools: {} } },
      groups: {
        shell: {
          tools: ["bash"],
          default: "full",
          args: [{ path: "command", regex: "^rm\\b", policy: "deny" }],
        },
      },
    },
    "rm file",
  );
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] The permissions policy denied this 'bash' call (mode: read, rule: bash:command:^rm\\b). The call was not executed.",
  );
});

test("a user denial names the user and states the call was not executed", async () => {
  const { result } = await runToolCall(modeConfig({}), "echo hi", {
    selectResult: "Deny",
  });
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] The user denied this 'bash' call (mode: read, rule: bash). The call was not executed. The user gave no reason. Do not retry this call; ask the user how to proceed.",
  );
});

test("a no-UI denial says approval was required but no UI was available", async () => {
  const { result } = await runToolCall(modeConfig({}), "echo hi", { hasUI: false });
  assert.equal(
    (result as { reason: string }).reason,
    "[permissions] This 'bash' call (mode: read, rule: bash) requires approval, but no interactive UI is available, so it was blocked. The call was not executed.",
  );
});

test("approval prompts include the session name label", async () => {
  const { result, prompts } = await runToolCall(modeConfig({}), "echo hi", {
    sessionName: "subagent: reviewer",
  });
  assert.equal(result, undefined);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].split("\n")[0], "Allow bash? [subagent reviewer]");
});

test("approval prompts use an unmodified session name label", async () => {
  const { result, prompts } = await runToolCall(modeConfig({}), "echo hi", {
    sessionName: "worker",
  });
  assert.equal(result, undefined);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].split("\n")[0], "Allow bash? [worker]");
});

test("non-TUI always allow saves the rule and allows later calls without prompting", async () => {
  await withSession({ selections: ["Always allow"] }, async (session) => {
    assert.equal(await session.callBash("npm test"), undefined);
    assert.equal(session.prompts.length, 1);
    assert.deepEqual(session.choices[0], ["Allow", "Always allow", "Deny"]);

    const file = path.join(session.cwd, ".pi", "permissions.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.modes.read.base, "read");
    assert.deepEqual(parsed.modes.read.tools.bash.args, [
      { path: "command", regex: "^npm test$", policy: "allow" },
    ]);

    assert.equal(await session.callBash("npm test"), undefined);
    assert.equal(session.prompts.length, 1);
  });
});

test("always allow saves only the prompted simple command", async () => {
  await withSession({ selections: ["Always allow"] }, async (session) => {
    assert.equal(await session.callBash("npm test && echo hi"), undefined);
    const file = path.join(session.cwd, ".pi", "permissions.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.modes.read.tools.bash.args[0].regex, "^npm test$");
  });
});

test("always allow saves a truncated prefix for a long command", async () => {
  await withSession({ selections: ["Always allow"] }, async (session) => {
    const command =
      "npm run build -- --filter /very/long/path/to/some/project/package/name";
    assert.equal(await session.callBash(command), undefined);
    const file = path.join(session.cwd, ".pi", "permissions.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(
      parsed.modes.read.tools.bash.args[0].regex,
      "^npm run build -- --filter .*",
    );
  });
});

test("always allow skips later pending split asks that match the saved rule", async () => {
  await withSession({ selections: ["Always allow"] }, async (session) => {
    const command =
      "npm run build -- --filter /very/long/path/to/some/project/package/one && npm run build -- --filter /very/long/path/to/some/project/package/two";
    assert.equal(await session.callBash(command), undefined);
    assert.equal(session.prompts.length, 1);
  });
});

test("an always-allow prefix rule does not override deny rules", async () => {
  await withSession({ selections: ["Always allow"] }, async (session) => {
    const longArg = "a".repeat(45);
    assert.equal(await session.callBash(`echo ${longArg} > tmpfile`), undefined);
    const result = await session.callBash(`echo ${longArg} > .env`);
    assert.match((result as { reason: string }).reason, /denied/);
  });
});

test("always allow is hidden for group-claimed tools", async () => {
  await withSession(
    {
      config: {
        mode: "read",
        modes: {
          read: { default: "ask", tools: { bash: { policy: "ask" } } },
        },
        groups: { shell: { tools: ["bash"], default: "ask" } },
      },
    },
    async (session) => {
      assert.equal(await session.callBash("npm test"), undefined);
      assert.deepEqual(session.choices[0], ["Allow", "Deny"]);
      assert.equal(fs.existsSync(path.join(session.cwd, ".pi", "permissions.json")), false);
    },
  );
});

test("always allow is hidden for a guard ask", async () => {
  await withSession(
    {
      config: {
        mode: "read",
        modes: {
          read: {
            default: "ask",
            tools: {
              bash: {
                policy: "ask",
                guards: [{ path: "command", regex: ".*", policy: "ask" }],
              },
            },
          },
        },
      },
    },
    async (session) => {
      assert.equal(await session.callBash("npm test"), undefined);
      assert.deepEqual(session.choices[0], ["Allow", "Deny"]);
    },
  );
});

test("always allow is hidden when the command is too long to truncate safely", async () => {
  await withSession({}, async (session) => {
    const longName = `${"a".repeat(51)} arg`;
    assert.equal(await session.callBash(longName), undefined);
    assert.deepEqual(session.choices[0], ["Allow", "Deny"]);
  });
});
