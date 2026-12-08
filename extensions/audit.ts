/**
 * Denial messages and audit entries for denied tool calls.
 */

import { Box, Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import type { GatedCall } from "./policy.ts";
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

function rejectedCommand(gated: GatedCall): string {
  const { call } = gated;
  const at = call.position === undefined ? "" : `${call.position.index} of ${call.position.total} `;
  return `disallowed command ${at}${quotedCommand(call.subject ?? "")}`;
}

/**
 * Why the call was blocked, as the model reads it. A reason the user typed
 * carries its source, so the model reads it as the user's words.
 */
function denialDetail(source: AuditSource, reason?: string): string {
  if (source === "no-ui") {
    return "no UI available to ask for approval";
  }
  if (source !== "user") {
    return reason ?? "no reason given";
  }
  return reason === undefined
    ? "the user denied the call, no reason given"
    : `denial reason from the user: ${reason}`;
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
      const detail = denialDetail(source, reason);
      const rejected = call.subject === undefined ? "" : `: ${rejectedCommand(gated)}`;
      return {
        block: true,
        reason: `[permissions] ${event.toolName} denied (mode: ${activeMode}, rule: ${policy.rule})${rejected}: ${detail}`,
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
