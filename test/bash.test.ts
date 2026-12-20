import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAlwaysAllowRegex,
  splitBashCall,
  splitBashCommand,
} from "../extensions/bash.ts";

test("splits a pipeline into simple commands", () => {
  const split = splitBashCommand("git diff | head -n 10");
  assert.equal(split.errors.length, 0);
  assert.deepEqual(split.commands.map((command) => command.text), ["git diff", "head -n 10"]);
});

test("does not report compound statements as calls", () => {
  const split = splitBashCommand("if [ -f x ]; then cat x; fi");
  assert.equal(split.errors.length, 0);
  assert.deepEqual(split.commands.map((command) => command.text), ["[ -f x ]", "cat x"]);
});

test("reports commands inside substitutions", () => {
  const split = splitBashCommand("echo $(rm -rf /tmp/x)");
  assert.deepEqual(split.commands.map((command) => command.text), [
    "echo $(rm -rf /tmp/x)",
    "rm -rf /tmp/x",
  ]);
});

test("keeps duplicate commands as separate calls", () => {
  const split = splitBashCommand("echo x; echo x");
  assert.deepEqual(split.commands.map((command) => command.text), ["echo x", "echo x"]);
});

test("reports parse errors for malformed input", () => {
  const split = splitBashCommand("if then");
  assert.ok(split.errors.length > 0);
});

test("marks a shell that reads stdin as a denial", () => {
  const split = splitBashCall({ toolName: "bash", input: { command: "cat file | sh" } });
  assert.ok(split !== undefined);
  assert.deepEqual(split.calls.map((call) => call.subject), ["cat file", "sh"]);
  assert.equal(split.calls[0].checkDenial, undefined);
  assert.match(split.calls[1].checkDenial ?? "", /reads commands from stdin/);
});

test("the bash adapter returns no calls for comments", () => {
  const split = splitBashCall({ toolName: "bash", input: { command: "# just a comment" } });
  assert.deepEqual(split, { calls: [] });
});

test("builds exact always-allow regexes for short commands", () => {
  assert.equal(buildAlwaysAllowRegex("npm test"), "^npm test$");
  assert.equal(buildAlwaysAllowRegex("npm run foo.bar"), "^npm run foo\\.bar$");
});

test("truncates long always-allow commands at complete argument boundaries", () => {
  const regex = buildAlwaysAllowRegex(
    "cargo run --bin foo -- /very/long/path/to/file/that/goes/past/fifty/characters.txt --arg=x",
  );
  assert.equal(regex, "^cargo run --bin foo -- .*");
  assert.ok(new RegExp(regex!).test(
    "cargo run --bin foo -- /very/long/path/to/file/that/goes/past/fifty/characters.txt --arg=x",
  ));
});

test("does not cut an always-allow prefix inside a quoted argument", () => {
  const regex = buildAlwaysAllowRegex(
    'echo "a very long quoted string argument that goes past the limit"',
  );
  assert.equal(regex, "^echo .*");
});

test("hides always allow when no safe prefix exists or for heredocs", () => {
  assert.equal(
    buildAlwaysAllowRegex("averyveryveryveryveryveryveryveryveryveryverylongcommandname arg"),
    undefined,
  );
  assert.equal(buildAlwaysAllowRegex("cat <<EOF\nhello\nEOF"), undefined);
  assert.equal(buildAlwaysAllowRegex("echo hi\necho bye"), undefined);
});
