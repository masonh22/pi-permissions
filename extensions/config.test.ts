import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadPermissionsConfig } from "./config.ts";

function bashArg(regex: string, policy: "allow" | "deny" | "ask") {
  return { path: "command", regex, policy };
}

function withConfig(
  config: unknown,
  run: (loaded: ReturnType<typeof loadPermissionsConfig>) => void,
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-test-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  fs.writeFileSync(path.join(dir, "permissions.json"), JSON.stringify(config));
  try {
    run(loadPermissionsConfig());
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("parses args and guards for tools and groups", () => {
  withConfig(
    {
      mode: "read",
      modes: {
        read: {
          default: "ask",
          tools: {
            bash: {
              policy: "ask",
              args: [bashArg("^git ", "allow")],
              guards: [{ regex: "\\|\\s*sh\\b", path: "command", policy: "deny" }],
            },
          },
        },
      },
      groups: {
        shell: {
          tools: ["bash"],
          default: "ask",
          args: [bashArg("^git ", "allow")],
          guards: [{ regex: "\\|\\s*sh\\b", path: "command", policy: "deny" }],
        },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);

      const bash = config.modes.resolved.read.tools.bash;
      assert.deepEqual(bash.args?.map((rule) => rule.path), ["command"]);
      assert.equal(bash.args?.[0].policy, "allow");
      assert.deepEqual(bash.guards?.map((rule) => rule.path), ["command"]);
      assert.equal(bash.guards?.[0].policy, "deny");

      const group = config.groups.definitions.shell;
      assert.deepEqual(group.args?.map((rule) => rule.path), ["command"]);
      assert.deepEqual(group.guards?.map((rule) => rule.path), ["command"]);
    },
  );
});

test("rejects an allow guard", () => {
  withConfig(
    {
      modes: {
        read: {
          tools: {
            bash: {
              policy: "ask",
              guards: [{ regex: "x", path: "command", policy: "allow" }],
            },
          },
        },
      },
    },
    ({ errors }) => {
      assert.ok(errors.some((error) => error.includes("guards can only use")));
    },
  );
});
