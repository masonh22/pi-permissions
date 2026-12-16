/**
 * Config loading and validation for <agent-dir>/permissions.json.
 * See README.md for the file format. The built-in modes in defaults.ts
 * are always defined, and the file's modes layer over them; see
 * layerModeDefinitions. Invalid entries are reported and dropped.
 */

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
import * as path from "node:path";
import { DEFAULT_CONFIG, DEFAULT_MODE_DEFINITIONS } from "./defaults.ts";
import {
  EMPTY_GROUPS,
  GROUP_LEVELS,
  buildModesConfig,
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

export function permissionsConfigPath(): string {
  return path.join(getAgentDir(), "permissions.json");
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
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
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
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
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
    ...(args.length > 0 ? { args } : {}),
    ...(guards === undefined ? {} : { guards }),
  };
}

function parseToolPolicy(
  tool: string,
  value: unknown,
  errors: string[],
  prefix: string,
): ToolPolicy | undefined {
  const where = `${prefix}tools["${tool}"]`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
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

function parseGroupDefinition(name: string, value: unknown, errors: string[]): GroupDefinition | undefined {
  const where = `permissions.json: groups["${name}"]`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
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

function parseGroups(value: unknown, errors: string[]): GroupsConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push('permissions.json: "groups" must be an object keyed by group name');
    return EMPTY_GROUPS;
  }
  const groups: GroupsConfig = { order: [], definitions: {} };
  for (const [name, groupValue] of Object.entries(value)) {
    if (name === "") {
      errors.push("permissions.json: group names must be non-empty");
      continue;
    }
    const definition = parseGroupDefinition(name, groupValue, errors);
    if (definition) {
      groups.order.push(name);
      groups.definitions[name] = definition;
    }
  }
  return groups;
}

function parseModeDefinition(name: string, value: unknown, errors: string[]): ModeDefinition | undefined {
  const where = whereMode(name);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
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
    if (typeof entry.tools !== "object" || entry.tools === null || Array.isArray(entry.tools)) {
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
 * Lay the file's mode definitions over the built-in definitions.
 *
 * A file mode whose "base" names itself inherits the built-in mode of
 * the same name: the two merge with mergeModeDefinition. Naming itself
 * with no built-in mode of that name is an error, and the definition
 * is dropped. Any other file mode replaces the built-in mode of the
 * same name.
 *
 * File mode names come first, in file order, then built-in names the
 * file does not define, so the file's first mode is the initial mode
 * when the file sets no "mode".
 */
function layerModeDefinitions(
  builtIn: Record<string, ModeDefinition>,
  file: Record<string, ModeDefinition>,
  errors: string[],
): Record<string, ModeDefinition> {
  const layered: Record<string, ModeDefinition> = {};
  for (const [name, definition] of Object.entries(file)) {
    if (definition.base === name) {
      const below = builtIn[name];
      if (below === undefined) {
        errors.push(
          `${whereMode(name)}: "base" names itself, but no built-in mode "${name}" exists to inherit from`,
        );
      } else {
        // Strip the self-reference so the merged mode keeps the
        // built-in mode's base as its own.
        const { base: _self, ...own } = definition;
        layered[name] = mergeModeDefinition(own, below);
      }
      continue;
    }
    layered[name] = definition;
  }
  for (const [name, definition] of Object.entries(builtIn)) {
    if (layered[name] === undefined) {
      layered[name] = definition;
    }
  }
  return layered;
}

function whereMode(name: string): string {
  return `permissions.json: modes["${name}"]`;
}

export function loadPermissionsConfig(): { config: PermissionsConfig; errors: string[] } {
  const file = permissionsConfigPath();

  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    // Missing or unreadable file: fall back to the built-in modes.
    return { config: DEFAULT_CONFIG, errors: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { config: DEFAULT_CONFIG, errors: [`permissions.json: invalid JSON (${message})`] };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { config: DEFAULT_CONFIG, errors: ["permissions.json: top level must be an object"] };
  }
  const root = parsed as Record<string, unknown>;

  const errors: string[] = [];

  const groups = root.groups === undefined ? EMPTY_GROUPS : parseGroups(root.groups, errors);

  if (typeof root.modes !== "object" || root.modes === null || Array.isArray(root.modes)) {
    errors.push('permissions.json: "modes" must be an object keyed by mode name');
    return { config: DEFAULT_CONFIG, errors };
  }
  if (root.default !== undefined || root.tools !== undefined) {
    errors.push('permissions.json: top-level "default"/"tools" do nothing; set them inside a mode');
  }

  let mode: string | undefined;
  if (root.mode !== undefined) {
    if (typeof root.mode !== "string" || root.mode === "") {
      errors.push('permissions.json: "mode" must be a non-empty string naming a mode');
    } else {
      mode = root.mode;
    }
  }

  const definitions: Record<string, ModeDefinition> = {};
  for (const [name, value] of Object.entries(root.modes)) {
    if (name === "") {
      errors.push("permissions.json: mode names must be non-empty");
      continue;
    }
    const definition = parseModeDefinition(name, value, errors);
    if (definition) {
      definitions[name] = definition;
    }
  }
  if (Object.keys(definitions).length === 0) {
    errors.push("permissions.json: no usable modes; using built-in modes");
  }
  // The layered definitions always contain the built-in modes, which
  // always resolve, so buildModesConfig cannot throw here.
  const modeConfig = buildModesConfig(
    layerModeDefinitions(DEFAULT_MODE_DEFINITIONS, definitions, errors),
    mode,
    errors,
  );
  return { config: { ...modeConfig, groups }, errors };
}
