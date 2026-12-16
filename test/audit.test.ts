import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { createAudit } from "../extensions/audit.ts";
import type { GatedCall } from "../extensions/policy.ts";

function auditWithEntries(): { audit: ReturnType<typeof createAudit>; entries: unknown[] } {
  const entries: unknown[] = [];
  const pi = {
    appendEntry(_type: string, data: unknown) {
      entries.push(data);
    },
  };
  return { audit: createAudit(pi as unknown as ExtensionAPI), entries };
}

const event = {
  type: "tool_call",
  toolName: "bash",
  toolCallId: "1",
  input: { command: "rm f" },
} as ToolCallEvent;

const gated: GatedCall = {
  call: { toolName: "bash", input: { command: "rm f" }, subject: "rm f" },
  policy: { decision: "deny", rule: "bash:command:^rm\\b" },
};

test("a user denial with a reason passes the reason through", () => {
  const { audit } = auditWithEntries();
  const blocked = audit.denyCall(event, gated, "user", "read", "not this path");
  assert.equal(
    blocked.reason,
    "[permissions] The user denied this 'bash' call (mode: read, rule: bash:command:^rm\\b). The call was not executed. Reason: not this path",
  );
});

test("a user denial without a reason names the mode and rule and forbids retrying", () => {
  const { audit } = auditWithEntries();
  const blocked = audit.denyCall(event, gated, "user", "read");
  assert.equal(
    blocked.reason,
    "[permissions] The user denied this 'bash' call (mode: read, rule: bash:command:^rm\\b). The call was not executed. The user gave no reason. Do not retry this call; ask the user how to proceed.",
  );
});

test("a user denial stores the reason, rule, and subject in the audit entry", () => {
  const { audit, entries } = auditWithEntries();
  audit.denyCall(event, gated, "user", "read", "not this path");
  const entry = entries[0] as Record<string, unknown>;
  assert.equal(entry.toolName, "bash");
  assert.equal(entry.toolCallId, "1");
  assert.equal(entry.rule, "bash:command:^rm\\b");
  assert.equal(entry.source, "user");
  assert.equal(entry.mode, "read");
  assert.equal(entry.command, "rm f");
  assert.equal(entry.reason, "not this path");
  assert.equal(typeof entry.timestamp, "string");
});
