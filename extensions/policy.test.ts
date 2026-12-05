import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluate,
  evaluateGuards,
  resolveCallPolicy,
  resolveMode,
  toolPatternRegex,
  type GroupDefinition,
  type GroupsConfig,
  type ModeDefinition,
  type PolicyConfig,
  type ToolPolicy,
} from "./policy.ts";

const bashPolicy: ToolPolicy = {
  policy: "ask",
  args: [{ path: "command", regex: /^git /, policy: "allow" }],
  guards: [{ path: "command", regex: /\|\s*sh\b/, policy: "deny" }],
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
  assert.equal(target.rule, "group shell (full, undeclared)");
  assert.equal(evaluate({ command: "rm -rf /tmp/x" }, target).decision, "deny");
  assert.equal(evaluateGuards({ command: "cat x | sh" }, target)?.decision, "ask");
});

test("mode inheritance merges args and guards with own rules first", () => {
  const definitions: Record<string, ModeDefinition> = {
    base: {
      tools: {
        bash: {
          policy: "ask",
          args: [{ path: "command", regex: /^git /, policy: "allow" }],
          guards: [{ path: "command", regex: /\|\s*sh\b/, policy: "deny" }],
        },
      },
    },
    own: {
      base: "base",
      tools: {
        bash: {
          policy: "ask",
          args: [{ path: "command", regex: /^git status$/, policy: "ask" }],
          guards: [{ path: "command", regex: /curl/, policy: "ask" }],
        },
      },
    },
  };
  const resolved = resolveMode(definitions, "own");
  const entry = resolved.tools.bash;
  assert.equal(entry.args?.length, 2);
  assert.equal(entry.guards?.length, 2);
  assert.equal(entry.args?.[0].policy, "ask");
  assert.equal(entry.guards?.[0].policy, "ask");
});
