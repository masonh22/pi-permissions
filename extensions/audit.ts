/**
 * Denial messages and audit entries for denied tool calls.
 */

import { Box, Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import type { GatedCall, PolicyDecision } from "./policy.ts";
import { quotedCommand } from "./tool-input.ts";

export type AuditSource = "user" | "policy" | "no-ui";

interface PermissionDenial {
  toolName: string;
  toolCallId: string;
  rule: string;
  source: AuditSource;
  mode: string;
  command?: string;
  reason?: string;
  timestamp: string;
}

export interface BlockResult {
  block: true;
  reason: string;
}

export interface Audit {
  denyCall(
    event: ToolCallEvent,
    gated: GatedCall,
    source: AuditSource,
    activeMode: string,
    reason?: string,
  ): BlockResult;
}

const AUDIT_ENTRY_TYPE = "permissions";

/**
 * The text a guard's regex matched, so the model knows which part of the
 * input to change.
 */
function firedOnClause(policy: PolicyDecision): string {
  const fired = policy.firedOn;
  return fired === undefined ? "" : ` The rule fired on: ${quotedCommand(fired)}.`;
}

/**
 * Returns the block reason the model sees for this call. The model stops or
 * retries depending on who it believes denied, so each source names its
 * actor: a human denial should stop the model, a policy refusal should send
 * it to change the call instead.
 */
function denialSentence(
  source: AuditSource,
  toolName: string,
  rule: string,
  mode: string,
  gated: GatedCall,
  reason?: string,
): string {
  const id = `'${toolName}' call (mode: ${mode}, rule: ${rule})`;
  const notExecuted = "The call was not executed.";
  let sentence: string;
  switch (source) {
    case "user":
      sentence =
        reason === undefined
          ? `The user denied this ${id}. ${notExecuted} The user gave no reason. Do not retry this call; ask the user how to proceed.`
          : `The user denied this ${id}. ${notExecuted} Reason: ${reason}`;
      break;
    case "no-ui":
      sentence = `This ${id} requires approval, but no interactive UI is available, so it was blocked. ${notExecuted}`;
      break;
    case "policy":
      sentence = `The permissions policy denied this ${id}. ${notExecuted}`;
      break;
  }
  return sentence + firedOnClause(gated.policy);
}

export function createAudit(pi: ExtensionAPI): Audit {
  const auditDenial = (entry: PermissionDenial): void => {
    try {
      pi.appendEntry(AUDIT_ENTRY_TYPE, entry);
    } catch {
      // Auditing is best effort; never block a decision on logging.
    }
  };

  return {
    denyCall(event, gated, source, activeMode, reason) {
      const { call, policy } = gated;
      auditDenial({
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        rule: policy.rule,
        source,
        mode: activeMode,
        ...(call.subject !== undefined ? { command: call.subject } : {}),
        ...(reason ? { reason } : {}),
        timestamp: new Date().toISOString(),
      });
      return {
        block: true,
        reason:
          `[permissions] ` +
          denialSentence(source, event.toolName, policy.rule, activeMode, gated, reason),
      };
    },
  };
}

/** Compact transcript renderer for permission denials. */
export function registerAuditRenderer(pi: ExtensionAPI): void {
  pi.registerEntryRenderer(AUDIT_ENTRY_TYPE, (entry, { expanded }, theme) => {
    const d = entry.data as PermissionDenial;
    const source = d.source === "user" ? "" : ` (${d.source})`;
    const reason = d.reason ? ` - ${d.reason}` : "";
    const command = d.command === undefined ? "" : ` ${quotedCommand(d.command)}`;
    const summary =
      theme.fg("error", `[deny] ${d.toolName}${command}`) +
      theme.fg("dim", ` mode: ${d.mode} rule: ${d.rule}${source}${reason}`);

    if (!expanded) {
      return new Text(summary);
    }
    const box = new Box(1, 0);
    box.addChild(new Text(summary));
    box.addChild(new Text(theme.fg("dim", JSON.stringify(d, null, 2))));
    return box;
  });
}
