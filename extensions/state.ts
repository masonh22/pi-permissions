/**
 * Active mode, group levels, the status row, and the process-wide shared
 * state used by every session in the process.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  loadPermissionsConfig,
  projectPermissionsConfigPath,
  writeAlwaysAllowRule,
  type AlwaysAllowSaveResult,
} from "./config.ts";
import { DEFAULT_CONFIG } from "./defaults.ts";
import {
  resolveModePolicy,
  type GroupLevel,
  type PermissionsConfig,
  type PolicyConfig,
} from "./policy.ts";

const STATUS_KEY = "permissions";
const ROOT_STATE_KEY = Symbol.for("pi-permissions.root-state.v1");

type PermissionListener = () => void;

interface SharedPermissions {
  activeMode: string;
  groupLevels: Record<string, GroupLevel>;
  listeners: Set<PermissionListener>;
}

interface ProcessPermissions {
  shared: SharedPermissions;
  activeSessions: number;
}

function createShared(mode: string, groupLevels: Record<string, GroupLevel>): SharedPermissions {
  return {
    activeMode: mode,
    groupLevels,
    listeners: new Set(),
  };
}

function getProcessPermissions(): ProcessPermissions {
  const host = globalThis as unknown as Record<PropertyKey, ProcessPermissions | undefined>;
  let processState = host[ROOT_STATE_KEY];
  if (processState === undefined || typeof processState.activeSessions !== "number") {
    processState = {
      shared: createShared(DEFAULT_CONFIG.mode, {}),
      activeSessions: 0,
    };
    host[ROOT_STATE_KEY] = processState;
  }
  return processState;
}

function emitChange(shared: SharedPermissions, source: PermissionListener | undefined): void {
  for (const listener of Array.from(shared.listeners)) {
    if (listener === source) {
      continue;
    }
    try {
      listener();
    } catch {
      // One session failing to refresh its status must not block the others.
    }
  }
}

export interface PermissionsState {
  readonly config: PermissionsConfig;
  readonly activeMode: string;
  readonly groupLevels: Record<string, GroupLevel>;
  startSession(ctx: ExtensionContext): void;
  shutdownSession(): void;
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
  saveAlwaysAllowRule(
    ctx: ExtensionContext,
    modeName: string,
    toolName: string,
    regex: string,
  ): AlwaysAllowSaveResult;
}

export function createPermissionsState(): PermissionsState {
  let config: PermissionsConfig = DEFAULT_CONFIG;
  let activeShared: SharedPermissions = getProcessPermissions().shared;
  let listenerTarget: SharedPermissions | undefined;
  let ownListener: PermissionListener | undefined;
  let currentCtx: ExtensionContext | undefined;
  let sessionActive = false;

  const updateStatus = (ctx: ExtensionContext): void => {
    let status = `mode: ${activeShared.activeMode}`;
    const changed = config.groups.order.filter(
      (name) => activeShared.groupLevels[name] !== config.groups.definitions[name].default,
    );
    if (changed.length > 0) {
      status += ` | ${changed.map((name) => `${name}: ${activeShared.groupLevels[name]}`).join(", ")}`;
    }
    ctx.ui.setStatus(STATUS_KEY, status);
  };

  const detachListener = (): void => {
    if (ownListener !== undefined && listenerTarget !== undefined) {
      listenerTarget.listeners.delete(ownListener);
    }
    listenerTarget = undefined;
  };

  const applyRemoteChange = (): void => {
    if (currentCtx !== undefined) {
      updateStatus(currentCtx);
    }
  };

  const attachListener = (target: SharedPermissions): void => {
    if (ownListener === undefined) {
      ownListener = applyRemoteChange;
    }
    listenerTarget = target;
    target.listeners.add(ownListener);
  };

  const cleanupSession = (): void => {
    if (!sessionActive) {
      return;
    }
    sessionActive = false;
    detachListener();
    const processState = getProcessPermissions();
    processState.activeSessions = Math.max(0, processState.activeSessions - 1);
    currentCtx = undefined;
  };

  const setMode = (name: string, ctx: ExtensionContext, notify = true): void => {
    activeShared.activeMode = name;
    updateStatus(ctx);
    if (notify) {
      ctx.ui.notify(`permissions mode: ${name}`, "info");
    }
    emitChange(activeShared, ownListener);
  };

  const setGroupLevel = (
    name: string,
    level: GroupLevel,
    ctx: ExtensionContext,
    notify = true,
  ): void => {
    activeShared.groupLevels[name] = level;
    updateStatus(ctx);
    if (notify) {
      ctx.ui.notify(`permissions group ${name}: ${level}`, "info");
    }
    emitChange(activeShared, ownListener);
  };

  const cycleMode = (ctx: ExtensionContext): void => {
    const cycle = config.modes.cycle;
    if (cycle.length < 2) {
      ctx.ui.notify("permissions: no other mode to cycle to; use /permissions <name>", "info");
      return;
    }
    // A hidden active mode is not in the cycle, so indexOf returns -1
    // and the rotation restarts from the first mode in the cycle.
    const index = cycle.indexOf(activeShared.activeMode);
    setMode(cycle[(index + 1) % cycle.length], ctx);
  };

  const loadConfig = (ctx: ExtensionContext): void => {
    const loaded = loadPermissionsConfig(ctx.cwd);
    config = loaded.config;
    for (const error of loaded.errors) {
      ctx.ui.notify(`permissions: ${error}`, "warning");
    }
  };

  const startSession = (ctx: ExtensionContext): void => {
    cleanupSession();
    currentCtx = ctx;
    loadConfig(ctx);

    const processState = getProcessPermissions();
    if (processState.activeSessions === 0) {
      const groupLevels: Record<string, GroupLevel> = {};
      for (const name of config.groups.order) {
        groupLevels[name] = config.groups.definitions[name].default;
      }
      processState.shared = createShared(config.mode, groupLevels);
    }

    activeShared = processState.shared;
    processState.activeSessions++;
    sessionActive = true;
    attachListener(activeShared);
    updateStatus(ctx);
  };

  const saveAlwaysAllowRule = (
    ctx: ExtensionContext,
    modeName: string,
    toolName: string,
    regex: string,
  ): AlwaysAllowSaveResult => {
    const modeConfig = config.modes.resolved[modeName];
    if (modeConfig === undefined) {
      return { ok: false, error: `mode "${modeName}" is not defined` };
    }
    const resolved = resolveModePolicy(toolName, modeConfig);
    const toolPolicy = resolved?.entry.policy ?? modeConfig.default;
    const result = writeAlwaysAllowRule(
      projectPermissionsConfigPath(ctx.cwd),
      modeName,
      toolName,
      toolPolicy,
      regex,
    );
    if (!result.ok) {
      return result;
    }
    loadConfig(ctx);
    updateStatus(ctx);
    return { ok: true };
  };

  const shutdownSession = (): void => {
    cleanupSession();
  };

  return {
    get config() {
      return config;
    },
    get activeMode() {
      return activeShared.activeMode;
    },
    get groupLevels() {
      return activeShared.groupLevels;
    },
    startSession,
    shutdownSession,
    activePolicy: () => config.modes.resolved[activeShared.activeMode],
    setMode,
    setGroupLevel,
    cycleMode,
    updateStatus,
    saveAlwaysAllowRule,
  };
}
