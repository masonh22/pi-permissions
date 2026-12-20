import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadPermissionsConfig, writeAlwaysAllowRule } from "../extensions/config.ts";
import { DEFAULT_MODE_DEFINITIONS } from "../extensions/defaults.ts";

function bashArg(regex: string, policy: "allow" | "deny" | "ask") {
  return { path: "command", regex, policy };
}

const builtInReadBash = DEFAULT_MODE_DEFINITIONS.read.tools!.bash;

function withConfig(
  config: unknown,
  run: (loaded: ReturnType<typeof loadPermissionsConfig>) => void,
  projectConfig?: unknown,
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-test-"));
  const cwd = path.join(dir, "project");
  fs.mkdirSync(cwd);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  fs.writeFileSync(path.join(dir, "permissions.json"), JSON.stringify(config));
  if (projectConfig !== undefined) {
    fs.mkdirSync(path.join(cwd, ".pi"));
    fs.writeFileSync(path.join(cwd, ".pi", "permissions.json"), JSON.stringify(projectConfig));
  }
  try {
    run(loadPermissionsConfig(cwd));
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
      mode: "custom",
      modes: {
        custom: {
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

      // A mode name the file invents starts from an empty definition, so
      // the file's own rules are the only ones present.
      const bash = config.modes.resolved.custom.tools.bash;
      assert.deepEqual(bash.args?.map((rule) => rule.path), ["command"]);
      assert.equal(bash.args?.[0].policy, "allow");
      assert.equal(bash.args?.[0].regex.source, "^git ");
      assert.deepEqual(bash.guards?.map((rule) => rule.path), ["command"]);
      assert.equal(bash.guards?.[0].policy, "deny");
      assert.equal(bash.guards?.[0].regex.source, "\\|\\s*sh\\b");

      const group = config.groups.definitions.shell;
      assert.deepEqual(group.args?.map((rule) => rule.path), ["command"]);
      assert.deepEqual(group.guards?.map((rule) => rule.path), ["command"]);
    },
  );
});

test("built-in modes stay defined when the file does not name them", () => {
  withConfig(
    {
      modes: {
        audit: { base: "read", default: "deny" },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(config.modes.order, ["audit", "read", "write", "full"]);
      assert.equal(config.mode, "audit");
      assert.deepEqual(
        config.modes.resolved.audit.tools.bash.args?.map((rule) => rule.regex.source),
        builtInReadBash.args!.map((rule) => rule.regex.source),
      );
      assert.equal(config.modes.resolved.write.tools.write.policy, "allow");
    },
  );
});

test("a file mode that names itself in base inherits the built-in mode", () => {
  withConfig(
    {
      modes: {
        read: {
          base: "read",
          tools: { bash: { policy: "ask", args: [bashArg("^npm test", "allow")] } },
        },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      const bash = config.modes.resolved.read.tools.bash;
      const firstNonDeny = bash.args!.findIndex((rule) => rule.policy !== "deny");
      assert.equal(bash.args![firstNonDeny].regex.source, "^npm test");
      assert.equal(bash.args?.length, builtInReadBash.args!.length + 1);
      assert.deepEqual(
        bash.guards?.map((rule) => rule.regex.source),
        builtInReadBash.guards!.map((rule) => rule.regex.source),
      );
      // The built-in "write" bases on "read", so it sees the file's rules too.
      const writeBash = config.modes.resolved.write.tools.bash;
      const writeFirstNonDeny = writeBash.args!.findIndex((rule) => rule.policy !== "deny");
      assert.equal(writeBash.args![writeFirstNonDeny].regex.source, "^npm test");
      assert.equal(writeBash.args?.length, builtInReadBash.args!.length + 1);
    },
  );
});

test("a file mode that shadows a built-in mode replaces it", () => {
  withConfig(
    {
      modes: {
        read: {
          default: "ask",
          tools: { bash: { policy: "ask", args: [bashArg("^git ", "allow")] } },
        },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      const bash = config.modes.resolved.read.tools.bash;
      assert.equal(bash.args?.length, 1);
      assert.equal(bash.args?.[0].regex.source, "^git ");
      assert.equal(bash.guards, undefined);
      // "write" still bases on the replacing "read".
      assert.equal(config.modes.resolved.write.tools.bash.args?.length, 1);
    },
  );
});

test("a file mode that names itself with no built-in mode of that name is dropped", () => {
  withConfig(
    { modes: { audit: { base: "audit", default: "deny" } } },
    ({ config, errors }) => {
      assert.ok(errors.some((error) => error.includes('"base" names itself')));
      assert.deepEqual(config.modes.order, ["read", "write", "full"]);
      assert.equal(config.mode, "read");
    },
  );
});

test("a file whose modes are all unusable falls back to the built-in modes", () => {
  withConfig(
    { modes: { broken: 5 } },
    ({ config, errors }) => {
      assert.ok(errors.some((error) => error.includes("no usable modes")));
      assert.deepEqual(config.modes.order, ["read", "write", "full"]);
      assert.equal(config.mode, "read");
    },
  );
});

test("a project mode layers over the agent file's modes", () => {
  withConfig(
    {
      mode: "audit",
      modes: {
        audit: { base: "read", default: "deny" },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(config.modes.order, ["audit", "read", "write", "full"]);
      assert.equal(config.mode, "audit");
      assert.equal(config.modes.resolved.audit.default, "deny");
      assert.equal(config.modes.resolved.audit.tools.bash.policy, "allow");
    },
    {
      modes: {
        audit: { base: "audit", tools: { bash: { policy: "allow" } } },
      },
    },
  );
});

test("the project file picks the initial mode and layers its own modes", () => {
  withConfig(
    { modes: { audit: { base: "read", default: "deny" } } },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      assert.equal(config.mode, "project");
      assert.equal(config.modes.resolved.project.tools.bash.policy, "allow");
      assert.equal(config.modes.resolved.audit.default, "deny");
      assert.deepEqual(config.modes.order, ["project", "audit", "read", "write", "full"]);
    },
    {
      mode: "project",
      modes: {
        project: { base: "read", tools: { bash: { policy: "allow" } } },
      },
    },
  );
});

test("a project mode that names itself inherits the agent file's mode", () => {
  withConfig(
    {
      modes: {
        audit: {
          base: "read",
          tools: { bash: { policy: "ask", args: [bashArg("^git ", "allow")] } },
        },
      },
    },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      const bash = config.modes.resolved.audit.tools.bash;
      const firstNonDeny = bash.args!.findIndex((rule) => rule.policy !== "deny");
      assert.equal(bash.args![firstNonDeny].regex.source, "^npm test");
      assert.equal(bash.args![firstNonDeny + 1].regex.source, "^git ");
    },
    {
      modes: {
        audit: {
          base: "audit",
          tools: { bash: { policy: "ask", args: [bashArg("^npm test", "allow")] } },
        },
      },
    },
  );
});

test("a project file with groups replaces the agent file's groups", () => {
  withConfig(
    { groups: { shell: { tools: ["bash"], default: "ask" } } },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(config.groups.order, ["notes"]);
      assert.ok(config.groups.definitions.notes);
    },
    { groups: { notes: { tools: ["mcp__notion__*"], default: "read" } } },
  );
});

test("a project file without groups keeps the agent file's groups", () => {
  withConfig(
    { groups: { shell: { tools: ["bash"], default: "ask" } } },
    ({ config, errors }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(config.groups.order, ["shell"]);
    },
    { modes: { audit: { base: "read" } } },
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

test("creates the project file and inherits the active mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-rule-test-"));
  const file = path.join(dir, ".pi", "permissions.json");
  try {
    const result = writeAlwaysAllowRule(file, "read", "bash", "ask", "^npm test$");
    assert.deepEqual(result, { ok: true });
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(parsed, {
      modes: {
        read: {
          base: "read",
          tools: {
            bash: {
              policy: "ask",
              args: [{ path: "command", regex: "^npm test$", policy: "allow" }],
            },
          },
        },
      },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("prepends an always-allow rule to an existing project mode entry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-rule-test-"));
  const file = path.join(dir, ".pi", "permissions.json");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        mode: "read",
        modes: {
          read: {
            tools: {
              bash: {
                policy: "ask",
                args: [{ path: "command", regex: "^git ", policy: "allow" }],
              },
            },
          },
        },
      }),
    );
    const result = writeAlwaysAllowRule(file, "read", "bash", "ask", "^npm test$");
    assert.deepEqual(result, { ok: true });
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.mode, "read");
    assert.equal(parsed.modes.read.base, undefined);
    assert.deepEqual(
      parsed.modes.read.tools.bash.args.map((rule: { regex: string }) => rule.regex),
      ["^npm test$", "^git "],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("does not overwrite an invalid project file with a new rule", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-permissions-rule-test-"));
  const file = path.join(dir, ".pi", "permissions.json");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{broken");
    const result = writeAlwaysAllowRule(file, "read", "bash", "ask", "^npm test$");
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
