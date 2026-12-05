/**
 * Active mode and group levels, their session persistence, and the status row.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadPermissionsConfig } from "./config.ts";
import { DEFAULT_CONFIG } from "./defaults.ts";
import {
  isGroupLevel,
  type GroupLevel,
  type PermissionsConfig,
  type PolicyConfig,
} from "./policy.ts";

const MODE_ENTRY_TYPE = "permissions-mode";
const GROUP_ENTRY_TYPE = "permissions-group";
const STATUS_KEY = "permissions";

interface PermissionModeEntry {
  mode: string;
  timestamp: string;
}

interface PermissionGroupEntry {
  group: string;
  level: GroupLevel;
  timestamp: string;
}

export interface PermissionsState {
  readonly config: PermissionsConfig;
  readonly activeMode: string;
  readonly groupLevels: Record<string, GroupLevel>;
  startSession(ctx: ExtensionContext): void;
  activePolicy(): PolicyConfig;
  setMode(name: string, ctx: ExtensionContext, notify?: boolean): void;
  setGroupLevel(
    name: string,
    level: GroupLevel,
    ctx: ExtensionContext,
    notify?: boolean,
  ): void;
  cycleMode(ctx: ExtensionContext): void;
  updateStatus(ctx: ExtensionContext): void;
}

export function createPermissionsState(pi: ExtensionAPI): PermissionsState {
  let config: PermissionsConfig = DEFAULT_CONFIG;
  let activeMode: string = config.mode;
  let groupLevels: Record<string, GroupLevel> = {};

  const updateStatus = (ctx: ExtensionContext): void => {
    let status = `mode: ${activeMode}`;
    const changed = config.groups.order.filter(
      (name) => groupLevels[name] !== config.groups.definitions[name].default,
    );
    if (changed.length > 0) {
      status += ` | ${changed.map((name) => `${name}: ${groupLevels[name]}`).join(", ")}`;
    }
    ctx.ui.setStatus(STATUS_KEY, status);
  };

  const restoreMode = (ctx: ExtensionContext): string | undefined => {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((e) => e.type === "custom" && e.customType === MODE_ENTRY_TYPE);
    const mode = (entry?.data as PermissionModeEntry | undefined)?.mode;
    return typeof mode === "string" && config.modes.resolved[mode] !== undefined
      ? mode
      : undefined;
  };

  const restoreGroupLevels = (ctx: ExtensionContext): void => {
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== GROUP_ENTRY_TYPE) {
        continue;
      }
      const data = entry.data as PermissionGroupEntry | undefined;
      if (data && isGroupLevel(data.level) && Object.hasOwn(config.groups.definitions, data.group)) {
        groupLevels[data.group] = data.level;
      }
    }
  };

  const setMode = (name: string, ctx: ExtensionContext, notify = true): void => {
    activeMode = name;
    pi.appendEntry(MODE_ENTRY_TYPE, {
      mode: name,
      timestamp: new Date().toISOString(),
    } satisfies PermissionModeEntry);
    updateStatus(ctx);
    if (notify) {
      ctx.ui.notify(`permissions mode: ${name}`, "info");
    }
  };

  const setGroupLevel = (
    name: string,
    level: GroupLevel,
    ctx: ExtensionContext,
    notify = true,
  ): void => {
    groupLevels[name] = level;
    pi.appendEntry(GROUP_ENTRY_TYPE, {
      group: name,
      level,
      timestamp: new Date().toISOString(),
    } satisfies PermissionGroupEntry);
    updateStatus(ctx);
    if (notify) {
      ctx.ui.notify(`permissions group ${name}: ${level}`, "info");
    }
  };

  const cycleMode = (ctx: ExtensionContext): void => {
    const cycle = config.modes.cycle;
    if (cycle.length < 2) {
      ctx.ui.notify("permissions: no other mode to cycle to; use /permissions <name>", "info");
      return;
    }
    // A hidden active mode is not in the cycle, so indexOf returns -1
    // and the rotation restarts from the first mode in the cycle.
    const index = cycle.indexOf(activeMode);
    setMode(cycle[(index + 1) % cycle.length], ctx);
  };

  const startSession = (ctx: ExtensionContext): void => {
    const loaded = loadPermissionsConfig();
    config = loaded.config;
    for (const error of loaded.errors) {
      ctx.ui.notify(`permissions: ${error}`, "warning");
    }
    activeMode = config.mode;
    groupLevels = {};
    for (const name of config.groups.order) {
      groupLevels[name] = config.groups.definitions[name].default;
    }
    const restored = restoreMode(ctx);
    if (restored !== undefined) {
      activeMode = restored;
    }
    restoreGroupLevels(ctx);
    updateStatus(ctx);
  };

  return {
    get config() {
      return config;
    },
    get activeMode() {
      return activeMode;
    },
    get groupLevels() {
      return groupLevels;
    },
    startSession,
    activePolicy: () => config.modes.resolved[activeMode],
    setMode,
    setGroupLevel,
    cycleMode,
    updateStatus,
  };
}
