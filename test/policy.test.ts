import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluate,
  evaluateGuards,
  resolveCallPolicy,
  mergeModeDefinition,
  resolveMode,
  toolPatternRegex,
  type GroupDefinition,
  type GroupsConfig,
  type ModeDefinition,
  type PolicyConfig,
  type ToolPolicy,
} from "../extensions/policy.ts";

const gitAllow = { path: "command", regex: /^git /, policy: "allow" } as const;
const statusAsk = { path: "command", regex: /^git status$/, policy: "ask" } as const;
const shGuard = { path: "command", regex: /\|\s*sh\b/, policy: "deny" } as const;
const curlAsk = { path: "command", regex: /curl/, policy: "ask" } as const;

const bashPolicy: ToolPolicy = {
  policy: "ask",
  args: [gitAllow],
  guards: [shGuard],
};

function modeWith(entry: ToolPolicy): PolicyConfig {
  return { default: "ask", tools: { bash: entry }, wildcards: [] };
}

function groupWith(entry: Omit<GroupDefinition, "tools" | "read" | "write" | "default">): GroupsConfig {
  return {
    order: ["shell"],
    definitions: {
      shell: {
        tools: [{ pattern: "bash", regex: toolPatternRegex("bash") }],
        read: [],
        write: [],
        default: "ask",
        ...entry,
      },
    },
  };
}

test("evaluates a call through its args rules", () => {
  const mode = modeWith(bashPolicy);
  const target = resolveCallPolicy("bash", mode, { order: [], definitions: {} }, {});
  assert.deepEqual(evaluate({ command: "git status" }, target), {
    decision: "allow",
    rule: `bash:command:${target.entry.args?.[0].regex.source}`,
  });
  assert.equal(evaluate({ command: "rm -rf /tmp/x" }, target).decision, "ask");
});

test("deny arg rules evaluate before earlier allow and ask rules", () => {
  const mode = resolveMode(
    {
      custom: {
        tools: {
          bash: {
            policy: "ask",
            args: [
              { path: "command", regex: /^echo unsafe/, policy: "ask" },
              { path: "command", regex: /^echo /, policy: "allow" },
              { path: "command", regex: /> \.env/, policy: "deny" },
            ],
          },
        },
      },
    },
    "custom",
  );
  const target = resolveCallPolicy("bash", mode, { order: [], definitions: {} }, {});
  assert.equal(evaluate({ command: "echo safe > .env" }, target).decision, "deny");
  assert.equal(evaluate({ command: "echo unsafe" }, target).decision, "ask");
  assert.equal(evaluate({ command: "echo safe" }, target).decision, "allow");
});

test("deny guards evaluate before earlier ask guards", () => {
  const mode = resolveMode(
    {
      custom: {
        tools: {
          bash: {
            policy: "ask",
            guards: [
              { path: "command", regex: /\|\s*sh\b/, policy: "ask" },
              { path: "command", regex: /curl/, policy: "deny" },
            ],
          },
        },
      },
    },
    "custom",
  );
  const target = resolveCallPolicy("bash", mode, { order: [], definitions: {} }, {});
  assert.equal(evaluateGuards({ command: "cat x | sh && curl y" }, target)?.decision, "deny");
  assert.equal(evaluateGuards({ command: "cat x | sh" }, target)?.decision, "ask");
});

test("evaluates guards against the original input only", () => {
  const mode = modeWith(bashPolicy);
  const target = resolveCallPolicy("bash", mode, { order: [], definitions: {} }, {});
  assert.equal(evaluateGuards({ command: "cat x | sh" }, target)?.decision, "deny");
  assert.equal(evaluateGuards({ command: "cat x" }, target), undefined);
});

test("a group claim supplies its own args and guards", () => {
  const mode = modeWith({ policy: "allow" });
  const groups = groupWith({
    args: [{ path: "command", regex: /\brm\b/, policy: "deny" }],
    guards: [{ path: "command", regex: /\|\s*sh\b/, policy: "ask" }],
  });
  const target = resolveCallPolicy("bash", mode, groups, { shell: "full" });
  assert.equal(target.rule, "bash");
  assert.equal(evaluate({ command: "rm -rf /tmp/x" }, target).decision, "deny");
  assert.equal(evaluateGuards({ command: "cat x | sh" }, target)?.decision, "ask");
});

test("mode inheritance merges args and guards with denies first and own rules first otherwise", () => {
  const definitions: Record<string, ModeDefinition> = {
    base: {
      tools: {
        bash: { policy: "ask", args: [gitAllow], guards: [shGuard] },
      },
    },
    own: {
      base: "base",
      tools: {
        bash: { policy: "ask", args: [statusAsk], guards: [curlAsk] },
      },
    },
  };
  const resolved = resolveMode(definitions, "own");
  const entry = resolved.tools.bash;
  assert.equal(entry.args?.length, 2);
  assert.equal(entry.guards?.length, 2);
  assert.equal(entry.args?.[0].regex.source, "^git status$");
  assert.equal(entry.guards?.[0].regex.source, "\\|\\s*sh\\b");
  assert.equal(entry.guards?.[1].regex.source, "curl");
});

test("mergeModeDefinition lets a set top field win and falls back to the bottom", () => {
  const bottom: ModeDefinition = {
    base: "root",
    default: "ask",
    hidden: true,
    tools: {
      bash: { policy: "ask", args: [gitAllow], guards: [shGuard] },
      grep: { policy: "allow" },
      "mcp__*": { policy: "ask" },
    },
  };

  const unset = mergeModeDefinition(
    { tools: { bash: { policy: "deny", args: [statusAsk] } } },
    bottom,
  );
  assert.equal(unset.base, "root");
  assert.equal(unset.default, "ask");
  assert.equal(unset.hidden, true);
  assert.deepEqual(
    unset.tools?.bash.args?.map((rule) => rule.regex.source),
    ["^git status$", "^git "],
  );
  assert.deepEqual(unset.tools?.grep, { policy: "allow" });
  assert.deepEqual(unset.tools?.["mcp__*"], { policy: "ask" });

  // hidden: false counts as set, so a top clears the bottom's hidden mode.
  const set = mergeModeDefinition(
    { base: "other", default: "deny", hidden: false },
    bottom,
  );
  assert.equal(set.base, "other");
  assert.equal(set.default, "deny");
  assert.equal(set.hidden, false);
});
