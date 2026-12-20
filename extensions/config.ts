/**
 * Config loading and validation for permissions.json. Loads the
 * agent file and the project file (<cwd>/.pi/permissions.json); see
 * README.md for the format and layerModeDefinitions for how the
 * layers merge. Invalid entries are reported and dropped.
 */

import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
import * as path from "node:path";
import { DEFAULT_MODE_DEFINITIONS } from "./defaults.ts";
import {
  EMPTY_GROUPS,
  GROUP_LEVELS,
  buildModesConfig,
  denyRulesFirst,
  isGroupLevel,
  mergeModeDefinition,
  toolPatternRegex,
  type ArgPolicy,
  type Decision,
  type GroupDefinition,
  type GroupsConfig,
  type GuardPolicy,
  type ModeDefinition,
  type PermissionsConfig,
  type ToolPattern,
  type ToolPolicy,
} from "./policy.ts";

const DECISIONS: readonly Decision[] = ["allow", "ask", "deny"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function permissionsConfigPath(): string {
  return path.join(getAgentDir(), "permissions.json");
}

export function projectPermissionsConfigPath(cwd: string): string {
  return path.join(cwd, CONFIG_DIR_NAME, "permissions.json");
}

function parseDecision(value: unknown, errors: string[], where: string): Decision | undefined {
  if (typeof value === "string" && (DECISIONS as readonly string[]).includes(value)) {
    return value as Decision;
  }
  errors.push(`${where}: policy must be one of "allow", "ask", "deny"`);
  return undefined;
}

function parseRegex(value: unknown, errors: string[], where: string): RegExp | undefined {
  if (typeof value !== "string" || value === "") {
    errors.push(`${where}: "regex" must be a non-empty string`);
    return undefined;
  }
  try {
    return new RegExp(value);
  } catch (err) {
    errors.push(`${where}: invalid regex (${err instanceof Error ? err.message : String(err)})`);
    return undefined;
  }
}

function parseArgPolicy(value: unknown, errors: string[], where: string): ArgPolicy | undefined {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return undefined;
  }
  const entry = value as Record<string, unknown>;

  if (typeof entry.path !== "string") {
    errors.push(`${where}: "path" must be a string (use "" to match the whole input)`);
    return undefined;
  }
  const regex = parseRegex(entry.regex, errors, where);
  const policy = parseDecision(entry.policy, errors, where);
  if (regex === undefined || policy === undefined) {
    return undefined;
  }
  return { path: entry.path, regex, policy };
}

function parseList<T>(
  value: unknown,
  errors: string[],
  where: string,
  parse: (value: unknown, errors: string[], where: string) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${where}: must be an array`);
    return undefined;
  }
  const parsed: T[] = [];
  value.forEach((item, i) => {
    const match = parse(item, errors, `${where}[${i}]`);
    if (match !== undefined) {
      parsed.push(match);
    }
  });
  return parsed;
}

function parseArgList(value: unknown, errors: string[], where: string): ArgPolicy[] | undefined {
  return parseList(value, errors, where, parseArgPolicy);
}

function parseGuardPolicy(
  value: unknown,
  errors: string[],
  where: string,
): GuardPolicy | undefined {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return undefined;
  }
  const entry = value as Record<string, unknown>;

  let path = "";
  let pathValid = true;
  if (entry.path !== undefined) {
    if (typeof entry.path !== "string") {
      errors.push(`${where}: "path" must be a string (use "" to match the whole input)`);
      pathValid = false;
    } else {
      path = entry.path;
    }
  }

  const regex = parseRegex(entry.regex, errors, where);
  const policy = parseDecision(entry.policy, errors, where);
  if (!pathValid || regex === undefined || policy === undefined) {
    return undefined;
  }
  if (policy === "allow") {
    errors.push(`${where}: guards can only use "deny" or "ask"`);
    return undefined;
  }
  return { path, regex, policy };
}

function parseGuardList(value: unknown, errors: string[], where: string): GuardPolicy[] | undefined {
  return parseList(value, errors, where, parseGuardPolicy);
}

interface ParsedRules {
  args?: ArgPolicy[];
  guards?: GuardPolicy[];
}

/** Parse the rule lists a tool entry or group can carry. */
function parseRuleSets(entry: Record<string, unknown>, errors: string[], where: string): ParsedRules {
  if (entry.wholeLine !== undefined) {
    errors.push(`${where}: use "guards" instead of "wholeLine"`);
  }

  const args: ArgPolicy[] = [];
  if (entry.args !== undefined) {
    const parsed = parseArgList(entry.args, errors, `${where}.args`);
    if (parsed) {
      args.push(...parsed);
    }
  }
  let guards: GuardPolicy[] | undefined;
  if (entry.guards !== undefined) {
    guards = parseGuardList(entry.guards, errors, `${where}.guards`);
  }

  return {
    ...(args.length > 0 ? { args: denyRulesFirst(args) } : {}),
    ...(guards === undefined ? {} : { guards: denyRulesFirst(guards) }),
  };
}

function parseToolPolicy(
  tool: string,
  value: unknown,
  errors: string[],
  prefix: string,
): ToolPolicy | undefined {
  const where = `${prefix}tools["${tool}"]`;
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  const policy = parseDecision(entry.policy, errors, where);

  // Rules are parsed even when the policy is invalid, so the user gets
  // all errors in one pass.
  const rules = parseRuleSets(entry, errors, where);

  if (!policy) {
    return undefined;
  }
  return { policy, ...rules };
}

function parseToolPatterns(value: unknown, errors: string[], where: string): ToolPattern[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${where}: must be an array of strings`);
    return undefined;
  }
  const parsed: ToolPattern[] = [];
  value.forEach((entry, i) => {
    if (typeof entry !== "string" || entry === "") {
      errors.push(`${where}[${i}]: must be a non-empty string`);
    } else {
      parsed.push({ pattern: entry, regex: toolPatternRegex(entry) });
    }
  });
  return parsed;
}

function parseGroupDefinition(name: string, value: unknown, errors: string[], label: string): GroupDefinition | undefined {
  const where = `${label}: groups["${name}"]`;
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return undefined;
  }
  const entry = value as Record<string, unknown>;

  const definition: GroupDefinition = { tools: [], read: [], write: [], default: "ask" };

  if (entry.description !== undefined) {
    if (typeof entry.description !== "string") {
      errors.push(`${where}: "description" must be a string`);
    } else {
      definition.description = entry.description;
    }
  }

  if (entry.tools === undefined) {
    errors.push(`${where}: "tools" is required`);
    return undefined;
  }
  const tools = parseToolPatterns(entry.tools, errors, `${where}.tools`);
  if (tools === undefined) {
    return undefined;
  }
  if (tools.length === 0) {
    errors.push(`${where}.tools: must list at least one tool pattern`);
    return undefined;
  }
  definition.tools = tools;

  if (entry.read !== undefined) {
    const read = parseToolPatterns(entry.read, errors, `${where}.read`);
    if (read) {
      definition.read = read;
    }
  }

  if (entry.write !== undefined) {
    const write = parseToolPatterns(entry.write, errors, `${where}.write`);
    if (write) {
      definition.write = write;
    }
  }

  if (entry.default !== undefined) {
    if (!isGroupLevel(entry.default)) {
      errors.push(`${where}: "default" must be one of ${GROUP_LEVELS.join(", ")}`);
    } else {
      definition.default = entry.default;
    }
  }

  Object.assign(definition, parseRuleSets(entry, errors, where));
  return definition;
}

function parseGroups(value: unknown, errors: string[], label: string): GroupsConfig {
  if (!isRecord(value)) {
    errors.push(`${label}: "groups" must be an object keyed by group name`);
    return EMPTY_GROUPS;
  }
  const groups: GroupsConfig = { order: [], definitions: {} };
  for (const [name, groupValue] of Object.entries(value)) {
    if (name === "") {
      errors.push(`${label}: group names must be non-empty`);
      continue;
    }
    const definition = parseGroupDefinition(name, groupValue, errors, label);
    if (definition) {
      groups.order.push(name);
      groups.definitions[name] = definition;
    }
  }
  return groups;
}

function parseModeDefinition(name: string, value: unknown, errors: string[], label: string): ModeDefinition | undefined {
  const where = whereMode(name, label);
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  const definition: ModeDefinition = {};

  if (entry.base !== undefined) {
    if (typeof entry.base !== "string" || entry.base === "") {
      errors.push(`${where}: "base" must be a non-empty string`);
    } else {
      definition.base = entry.base;
    }
  }
  if (entry.hidden !== undefined) {
    if (typeof entry.hidden !== "boolean") {
      errors.push(`${where}: "hidden" must be a boolean`);
    } else {
      definition.hidden = entry.hidden;
    }
  }
  if (entry.default !== undefined) {
    const parsed = parseDecision(entry.default, errors, `${where}: "default"`);
    if (parsed) {
      definition.default = parsed;
    }
  }
  if (entry.tools !== undefined) {
    if (!isRecord(entry.tools)) {
      errors.push(`${where}: "tools" must be an object keyed by tool name`);
    } else {
      const tools: Record<string, ToolPolicy> = {};
      for (const [tool, toolValue] of Object.entries(entry.tools)) {
        const parsed = parseToolPolicy(tool, toolValue, errors, `${where}.`);
        if (parsed) {
          tools[tool] = parsed;
        }
      }
      definition.tools = tools;
    }
  }
  return definition;
}

/**
 * Lay file definitions over the definitions below them. A definition
 * whose "base" names itself merges over the definition below of the
 * same name; naming itself with no definition below is an error and
 * drops it. Any other definition replaces the one below of the same
 * name. File names come first, in file order.
 */
function layerModeDefinitions(
  below: Record<string, ModeDefinition>,
  file: Record<string, ModeDefinition>,
  errors: string[],
  label: string,
): Record<string, ModeDefinition> {
  const layered: Record<string, ModeDefinition> = {};
  for (const [name, definition] of Object.entries(file)) {
    if (definition.base === name) {
      const lower = below[name];
      if (lower === undefined) {
        errors.push(
          `${whereMode(name, label)}: "base" names itself, but no mode "${name}" exists below it to inherit from`,
        );
      } else {
        // Strip the self-reference so the merged mode keeps the
        // lower definition's base.
        const { base: _self, ...own } = definition;
        layered[name] = mergeModeDefinition(own, lower);
      }
      continue;
    }
    layered[name] = definition;
  }
  for (const [name, definition] of Object.entries(below)) {
    if (layered[name] === undefined) {
      layered[name] = definition;
    }
  }
  return layered;
}

function whereMode(name: string, label: string): string {
  return `${label}: modes["${name}"]`;
}

/** One parsed permissions.json, before any layering. */
interface ParsedFile {
  mode?: string;
  groups?: GroupsConfig;
  definitions: Record<string, ModeDefinition>;
}

/** Parse one permissions.json; undefined when the file is missing, unreadable, or unparseable. */
function parsePermissionsFile(file: string, label: string, errors: string[]): ParsedFile | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`${label}: invalid JSON (${message})`);
    return undefined;
  }

  if (!isRecord(parsed)) {
    errors.push(`${label}: top level must be an object`);
    return undefined;
  }
  const root = parsed as Record<string, unknown>;

  const groups = root.groups === undefined ? undefined : parseGroups(root.groups, errors, label);

  let hasModes = false;
  const modes: Record<string, unknown> = {};
  if (root.modes !== undefined) {
    if (!isRecord(root.modes)) {
      errors.push(`${label}: "modes" must be an object keyed by mode name`);
    } else {
      hasModes = true;
      Object.assign(modes, root.modes);
    }
  }
  if (root.default !== undefined || root.tools !== undefined) {
    errors.push(`${label}: top-level "default"/"tools" do nothing; set them inside a mode`);
  }

  let mode: string | undefined;
  if (root.mode !== undefined) {
    if (typeof root.mode !== "string" || root.mode === "") {
      errors.push(`${label}: "mode" must be a non-empty string naming a mode`);
    } else {
      mode = root.mode;
    }
  }

  const definitions: Record<string, ModeDefinition> = {};
  for (const [name, value] of Object.entries(modes)) {
    if (name === "") {
      errors.push(`${label}: mode names must be non-empty`);
      continue;
    }
    const definition = parseModeDefinition(name, value, errors, label);
    if (definition) {
      definitions[name] = definition;
    }
  }
  if (hasModes && Object.keys(definitions).length === 0) {
    errors.push(`${label}: no usable modes; using the modes below this file`);
  }
  return { mode, groups, definitions };
}

export type AlwaysAllowSaveResult = { ok: true } | { ok: false; error: string };

class RuleWriteError extends Error {}

function childObject(
  parent: Record<string, unknown>,
  key: string,
  error: string,
  initial: Record<string, unknown> = {},
): Record<string, unknown> {
  const value = parent[key];
  if (value === undefined) {
    parent[key] = initial;
    return initial;
  }
  if (!isRecord(value)) {
    throw new RuleWriteError(error);
  }
  return value;
}

function childArray(
  parent: Record<string, unknown>,
  key: string,
  error: string,
): unknown[] {
  const value = parent[key];
  if (value === undefined) {
    const created: unknown[] = [];
    parent[key] = created;
    return created;
  }
  if (!Array.isArray(value)) {
    throw new RuleWriteError(error);
  }
  return value;
}

/**
 * Add an allow arg rule for one tool to the project permissions file.
 * Creates the file, mode, and tool entry when missing. A new mode entry
 * uses "base": modeName so it inherits the existing mode definition.
 */
export function writeAlwaysAllowRule(
  file: string,
  modeName: string,
  toolName: string,
  toolPolicy: Decision,
  regex: string,
): AlwaysAllowSaveResult {
  try {
    new RegExp(regex);
  } catch (err) {
    return {
      ok: false,
      error: `invalid regex (${err instanceof Error ? err.message : String(err)})`,
    };
  }

  let root: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isRecord(parsed)) {
      return { ok: false, error: "project permissions file top level must be an object" };
    }
    root = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  try {
    const modes = childObject(root, "modes", '"modes" must be an object keyed by mode name');
    const modeEntry = childObject(
      modes,
      modeName,
      `mode "${modeName}" must be an object`,
      { base: modeName },
    );
    const tools = childObject(modeEntry, "tools", `mode "${modeName}" tools must be an object`);
    const toolEntry = childObject(
      tools,
      toolName,
      `tool "${toolName}" entry must be an object`,
      { policy: toolPolicy },
    );
    if (toolEntry.policy === undefined) {
      toolEntry.policy = toolPolicy;
    }
    const args = childArray(toolEntry, "args", `tool "${toolName}" args must be an array`);
    args.unshift({ path: "command", regex, policy: "allow" });
  } catch (err) {
    if (err instanceof RuleWriteError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(root, null, 2)}\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
  return { ok: true };
}

/**
 * Load both files and merge them. The project file loads without a
 * separate trust check: loading a project extension already required
 * the project's trust.
 */
export function loadPermissionsConfig(cwd: string = process.cwd()): { config: PermissionsConfig; errors: string[] } {
  const errors: string[] = [];
  const agentLabel = "agent permissions.json";
  const projectLabel = ".pi/permissions.json";

  const agent = parsePermissionsFile(permissionsConfigPath(), agentLabel, errors);
  const project = parsePermissionsFile(projectPermissionsConfigPath(cwd), projectLabel, errors);

  const groups = project?.groups ?? agent?.groups ?? EMPTY_GROUPS;
  const mode = project?.mode ?? agent?.mode;

  let definitions = layerModeDefinitions(DEFAULT_MODE_DEFINITIONS, agent?.definitions ?? {}, errors, agentLabel);
  definitions = layerModeDefinitions(definitions, project?.definitions ?? {}, errors, projectLabel);

  // The layered definitions always contain the built-in modes, which
  // always resolve, so buildModesConfig cannot throw here.
  const modeConfig = buildModesConfig(definitions, mode, errors);
  return { config: { ...modeConfig, groups }, errors };
}
