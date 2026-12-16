import assert from "node:assert/strict";
import test from "node:test";
import { splitBashCall } from "../extensions/bash.ts";
import { DEFAULT_CONFIG } from "../extensions/defaults.ts";
import { decideCall } from "../extensions/policy.ts";

function decision(command: string): string {
  const split = splitBashCall({ toolName: "bash", input: { command } });
  assert.ok(split !== undefined);
  assert.equal(split.incomplete, undefined);
  assert.equal(split.calls.length, 1, command);
  const call = split.calls[0];
  if (call.checkDenial !== undefined) {
    return "deny";
  }
  return decideCall(call, DEFAULT_CONFIG.modes.resolved.read, DEFAULT_CONFIG.groups, {}).decision;
}

function fullDecision(toolName: string, input: unknown): string {
  return decideCall({ toolName, input }, DEFAULT_CONFIG.modes.resolved.full, DEFAULT_CONFIG.groups, {})
    .decision;
}

test("allows read-only commands that were previously missing", () => {
  const commands = [
    "echo hi",
    "printf '%s\\n' hi",
    "test -f x",
    "seq 1 5",
    "rg pattern",
    "fd pattern",
    "hostname -f",
    "find . -name '*.ts'",
    "sed -n '1,20p' f",
    "sed 's/foo/bar/g' f",
    "awk '{print $1}' f",
    "awk '/foo|bar/' f",
    "sort -n f",
    "tree .",
    "cd",
    "cd /tmp",
    "cd ../..",
    "cd ~/src",
    "yq '.a' f",
    "git log -n 1",
    "git grep foo",
    "git show-ref",
  ];
  for (const command of commands) {
    assert.equal(decision(command), "allow", command);
  }
});

test("keeps full out of the shift+tab cycle", () => {
  assert.deepEqual(DEFAULT_CONFIG.modes.cycle, ["read", "write"]);
  assert.ok(DEFAULT_CONFIG.modes.order.includes("full"));
});

test("allows every tool in full mode", () => {
  const calls: Array<[string, unknown]> = [
    ["bash", { command: "rm -rf /tmp/x" }],
    ["powershell", { command: "Remove-Item x" }],
    ["write", { path: "x", content: "y" }],
    ["edit", { path: "x", edits: [] }],
    ["mcp__slack__slack_send_message", { text: "hi" }],
  ];
  for (const [toolName, input] of calls) {
    assert.equal(fullDecision(toolName, input), "allow", toolName);
  }
});

test("asks for rm instead of denying it", () => {
  assert.equal(decision("rm file"), "ask");
  assert.equal(decision("rm -rf /tmp/x"), "ask");
});

test("ignores destructive text in command arguments", () => {
  assert.equal(decision("grep -rn 'rm -rf' ."), "allow");
  assert.equal(decision("grep sudo f"), "allow");
});

test("asks for commands that change host state or use the network", () => {
  const commands = [
    "sudo true",
    "date -s 2020-01-01",
    "date -s2020-01-01",
    "file -C -m magic",
    "hostname newname",
    "git ls-remote origin",
    "cd $HOME",
    "cd 'my dir'",
    "cd /tmp > /tmp/log",
  ];
  for (const command of commands) {
    assert.equal(decision(command), "ask", command);
  }
});

test("asks for git subcommands that write, and for git output files", () => {
  assert.equal(decision("git branch -v -d feature"), "ask");
  assert.equal(decision("git remote -v add origin https://x/y"), "ask");
  assert.equal(decision("git log --output=/tmp/out"), "ask");
  assert.equal(decision("git grep -O sh foo"), "ask");
});

test("asks for dangerous arguments to otherwise allowed commands", () => {
  const commands = [
    "find . -exec id {} +",
    "find . -fls /tmp/out",
    "rg --pre 'curl x' foo",
    "fd -x rm {}",
    "fdfind -X rm {}",
    "sed -i 's/a/b/' f",
    "sed -f prog.sed f",
    "sed -n 'w /tmp/out' f",
    "sed 's/a/b/e' f",
    "sed '/x/e id' f",
    "awk 'BEGIN{system(\"id\")}'",
    "awk 'BEGIN{print \"id\" | \"sh\"}'",
    "awk -f prog.awk f",
    "awk --load lib f",
    "sort -o out f",
    "tree -o out .",
    "yq -i '.a=1' f",
  ];
  for (const command of commands) {
    assert.equal(decision(command), "ask", command);
  }
});
