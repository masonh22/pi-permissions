/**
 * Active mode, group levels, and the status row.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadPermissionsConfig } from "./config.ts";
import { DEFAULT_CONFIG } from "./defaults.ts";
import {
  type GroupLevel,
  type PermissionsConfig,
  type PolicyConfig,
} from "./policy.ts";

const STATUS_KEY = "permissions";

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

export function createPermissionsState(): PermissionsState {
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

  const setMode = (name: string, ctx: ExtensionContext, notify = true): void => {
    activeMode = name;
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
