/**
 * Gate tool calls through the policy: evaluate split calls, apply guards,
 * and run the deny and ask steps in order.
 */

import type { ExtensionContext, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import type { Audit, AuditSource, BlockResult } from "./audit.ts";
import { buildAlwaysAllowRegex, splitBashCall } from "./bash.ts";
import type { AlwaysAllowSaveResult } from "./config.ts";
import { promptApproval, type ApprovalRequest } from "./prompt.ts";
import {
  decideCall,
  evaluate,
  evaluateGuards,
  resolveCallPolicy,
  type GatedCall,
  type GroupLevel,
  type GroupsConfig,
  type PolicyConfig,
  type PolicyDecision,
  type SplitResult,
  type Splitter,
  type ToolCall,
} from "./policy.ts";
import { summarizeCommand } from "./tool-input.ts";

/** Splitters for tools whose one call runs several calls. */
const SPLITTERS: Record<string, Splitter> = { bash: splitBashCall };

export interface GateDependencies {
  mode: PolicyConfig;
  groups: GroupsConfig;
  activeMode: string;
  groupLevels: Record<string, GroupLevel>;
  audit: Audit;
  saveAlwaysAllowRule(
    ctx: ExtensionContext,
    modeName: string,
    toolName: string,
    regex: string,
  ): AlwaysAllowSaveResult;
}

function denyCall(
  event: ToolCallEvent,
  gated: GatedCall,
  source: AuditSource,
  deps: GateDependencies,
  reason?: string,
): BlockResult {
  return deps.audit.denyCall(event, gated, source, deps.activeMode, reason);
}

function sessionPromptLabel(ctx: ExtensionContext): string | undefined {
  try {
    const name = ctx.sessionManager.getSessionName?.()?.trim();
    if (name === undefined || name.length === 0) {
      return undefined;
    }
    return name.replace(/:\s*/g, " ").replace(/\s+/g, " ");
  } catch {
    return undefined;
  }
}

function approvalRequest(
  event: ToolCallEvent,
  call: ToolCall,
  ctx: ExtensionContext,
): ApprovalRequest {
  const label = sessionPromptLabel(ctx);
  const suffix = label === undefined ? "" : ` [${label}]`;
  const subject = call.subject;
  const parentSubject = call.parentSubject;
  if (subject === undefined || parentSubject === undefined) {
    return {
      toolName: event.toolName,
      input: call.input,
      ...(label === undefined ? {} : { title: `Allow ${event.toolName}?${suffix}` }),
    };
  }
  return {
    toolName: event.toolName,
    input: call.input,
    title: `Allow \`${summarizeCommand(subject)}\`?${suffix}`,
    showInput: false,
    note: `From \`${summarizeCommand(parentSubject)}\``,
  };
}

function denyFirst(
  event: ToolCallEvent,
  calls: GatedCall[],
  deps: GateDependencies,
): BlockResult | undefined {
  const denied = calls.filter((gated) => gated.policy.decision === "deny");
  if (denied.length === 0) {
    return undefined;
  }
  const rejected = denied.find((gated) => gated.call.subject !== undefined) ?? denied[0];
  return denyCall(event, rejected, "policy", deps);
}

function matchesAlwaysAllow(call: ToolCall, regexes: RegExp[]): boolean {
  if (regexes.length === 0) {
    return false;
  }
  if (typeof call.input !== "object" || call.input === null) {
    return false;
  }
  const command = (call.input as { command?: unknown }).command;
  return (
    typeof command === "string" && regexes.some((regex) => regex.test(command))
  );
}

async function promptAsks(
  event: ToolCallEvent,
  calls: GatedCall[],
  ctx: ExtensionContext,
  deps: GateDependencies,
  allowAlways = false,
): Promise<BlockResult | undefined> {
  const savedAlwaysAllow: RegExp[] = [];
  for (const gated of calls) {
    if (gated.policy.decision !== "ask") {
      continue;
    }
    if (
      event.toolName === "bash" && matchesAlwaysAllow(gated.call, savedAlwaysAllow)
    ) {
      continue;
    }
    if (!ctx.hasUI) {
      return denyCall(event, gated, "no-ui", deps);
    }
    const request = approvalRequest(event, gated.call, ctx);
    if (allowAlways && event.toolName === "bash" && gated.call.subject !== undefined) {
      const regex = buildAlwaysAllowRegex(gated.call.subject);
      if (regex !== undefined) {
        request.alwaysAllowRegex = regex;
      }
    }
    const approval = await promptApproval(ctx, request);
    if (approval.action === "deny") {
      return denyCall(event, gated, "user", deps, approval.reason);
    }
    if (approval.action === "always-allow") {
      const saved = deps.saveAlwaysAllowRule(
        ctx,
        deps.activeMode,
        event.toolName,
        approval.regex,
      );
      if (!saved.ok) {
        ctx.ui.notify(
          `permissions: could not save always-allow rule: ${saved.error}`,
          "warning",
        );
      } else {
        savedAlwaysAllow.push(new RegExp(approval.regex));
      }
    }
  }
  return undefined;
}

async function gateCalls(
  event: ToolCallEvent,
  calls: GatedCall[],
  ctx: ExtensionContext,
  deps: GateDependencies,
): Promise<BlockResult | undefined> {
  const denied = denyFirst(event, calls, deps);
  if (denied !== undefined) {
    return denied;
  }
  return promptAsks(event, calls, ctx, deps);
}

function evaluateCall(call: ToolCall, deps: GateDependencies): GatedCall {
  if (call.checkDenial !== undefined) {
    return {
      call,
      policy: { decision: "deny", rule: `check: ${call.checkDenial}` },
    };
  }
  return { call, policy: decideCall(call, deps.mode, deps.groups, deps.groupLevels) };
}

/** A guard ask suppresses child asks; child denies still block the call. */
async function gateSplitCall(
  event: ToolCallEvent,
  call: ToolCall,
  split: SplitResult,
  ctx: ExtensionContext,
  deps: GateDependencies,
): Promise<BlockResult | undefined> {
  const resolved = resolveCallPolicy(
    call.toolName,
    deps.mode,
    deps.groups,
    deps.groupLevels,
  );
  const guardDecision = evaluateGuards(call.input, resolved);
  const guard: GatedCall | undefined =
    guardDecision === undefined ? undefined : { call, policy: guardDecision };
  const whole = (): GatedCall => guard ?? { call, policy: evaluate(call.input, resolved) };

  if (split.incomplete !== undefined) {
    const wholeCall = whole();
    const policy: PolicyDecision =
      wholeCall.policy.decision === "deny"
        ? wholeCall.policy
        : { decision: "ask", rule: `${wholeCall.policy.rule} (${split.incomplete})` };
    return gateCalls(event, [{ call, policy }], ctx, deps);
  }

  if (split.calls.length === 0) {
    // The input holds no call: an empty command or only comments.
    return gateCalls(event, [whole()], ctx, deps);
  }

  const children = split.calls.map((child) => evaluateCall(child, deps));
  const denied = denyFirst(event, guard === undefined ? children : [guard, ...children], deps);
  if (denied !== undefined) {
    return denied;
  }
  if (guard?.policy.decision === "ask") {
    return promptAsks(event, [guard], ctx, deps);
  }
  return promptAsks(
    event,
    children,
    ctx,
    deps,
    resolved.group === undefined,
  );
}

/** Returns a block result when the call is denied; undefined lets it run. */
export async function gateToolCall(
  event: ToolCallEvent,
  ctx: ExtensionContext,
  deps: GateDependencies,
): Promise<BlockResult | undefined> {
  const call: ToolCall = { toolName: event.toolName, input: event.input };
  const splitter = SPLITTERS[event.toolName];
  if (splitter === undefined) {
    return gateCalls(event, [evaluateCall(call, deps)], ctx, deps);
  }

  const split = splitter(call);
  if (split === undefined) {
    return gateCalls(event, [evaluateCall(call, deps)], ctx, deps);
  }
  return gateSplitCall(event, call, split, ctx, deps);
}
