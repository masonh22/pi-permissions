/**
 * Permissions extension: gates every tool call through the policy.
 * See README.md for configuration and behavior.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAudit, registerAuditRenderer } from "./audit.ts";
import { registerPermissionsUi } from "./commands.ts";
import { gateToolCall } from "./gate.ts";
import { createPermissionsState } from "./state.ts";

export default function permissionsExtension(pi: ExtensionAPI) {
  const state = createPermissionsState();
  const audit = createAudit(pi);

  registerAuditRenderer(pi);
  registerPermissionsUi(pi, state);

  pi.on("session_start", (_event, ctx) => {
    state.startSession(ctx);
  });

  pi.on("session_shutdown", () => {
    state.shutdownSession();
  });

  pi.on("tool_call", (event, ctx) =>
    gateToolCall(event, ctx, {
      mode: state.activePolicy(),
      groups: state.config.groups,
      activeMode: state.activeMode,
      groupLevels: state.groupLevels,
      audit,
      saveAlwaysAllowRule: state.saveAlwaysAllowRule,
    }),
  );
}
