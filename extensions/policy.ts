/**
 * Permission policy model and engine. See README.md for the config format
 * and evaluation order.
 */

export type Decision = "allow" | "deny" | "ask";

/** One call the policy judges. */
export interface ToolCall {
  toolName: string;
  input: unknown;
  /** Text that identifies this call in prompts and audit entries. */
  subject?: string;
  /** Text of the call this one came from, when a split produced it. */
  parentSubject?: string;
  /** Reason a built-in check rejects this call. */
  checkDenial?: string;
}

/** Calls a splitter found, plus whether the split covered the original input. */
export interface SplitResult {
  calls: ToolCall[];
  /** Why the split may not cover the original input. */
  incomplete?: string;
}

/** Turns one call into the calls it runs. */
export type Splitter = (call: ToolCall) => SplitResult | undefined;

/** Access level for a tool group, from most to least restrictive. */
export type GroupLevel = "deny" | "ask" | "read" | "write" | "full";

/** Group levels in cycle order. */
export const GROUP_LEVELS: readonly GroupLevel[] = ["deny", "ask", "read", "write", "full"];

/** Returns whether value is a group level. */
export function isGroupLevel(value: unknown): value is GroupLevel {
  return typeof value === "string" && (GROUP_LEVELS as readonly string[]).includes(value);
}

/** Result of evaluating a tool call against the policy. */
export interface PolicyDecision {
  decision: Decision;
  /** Which rule produced this decision. */
  rule: string;
  /** The text a guard's regex matched. */
  firedOn?: string;
}

/** Return a new list with deny rules first, preserving order within each group. */
export function denyRulesFirst<T extends { policy: Decision }>(
  rules: readonly T[],
): T[] {
  return [...rules].sort(
    (a, b) => Number(b.policy === "deny") - Number(a.policy === "deny"),
  );
}

/** One call paired with the policy decision made against it. */
export interface GatedCall {
  call: ToolCall;
  policy: PolicyDecision;
}

/** Argument-level policy override. */
export interface ArgPolicy {
  /** Dot path into the tool input ("" matches the whole input as JSON). */
  path: string;
  /** Precompiled regular expression tested against the value. */
  regex: RegExp;
  policy: Decision;
}

/** Guard rule, tested against the original call input before a split. */
export interface GuardPolicy {
  /** Dot path into the tool input ("" matches the whole input as JSON). */
  path: string;
  /** Precompiled regular expression tested against the value. */
  regex: RegExp;
  policy: "deny" | "ask";
}

/** Per-tool policy with optional argument rules and guards. */
export interface ToolPolicy {
  /** Fallback when no rule matches. */
  policy: Decision;
  /** Argument matchers; deny rules run first, then the rest in order. */
  args?: ArgPolicy[];
  /** Whole-call guards, tested before a split; deny guards run first. */
  guards?: GuardPolicy[];
}

/** A tool entry resolved for one call, from a group or a mode. */
export interface ResolvedPolicy {
  entry: ToolPolicy;
  /** Which rule selected this entry. */
  rule: string;
  /** Name of the group that claimed the tool, when a group supplied this policy. */
  group?: string;
}

/** Fully resolved policy for one mode. Tools are keyed by tool name. */
export interface PolicyConfig {
  default: Decision;
  tools: Record<string, ToolPolicy>;
  /** Wildcard "tools" entries, tested after exact names in order; first match wins. */
  wildcards: WildcardToolPolicy[];
}

/** A wildcard "tools" entry from a mode, kept in match order. */
export interface WildcardToolPolicy {
  /** Tool name pattern where "*" matches any characters. */
  pattern: string;
  /** The pattern, compiled at load time. */
  regex: RegExp;
  policy: ToolPolicy;
}

/** One mode as written in the config file, before its base is resolved. */
export interface ModeDefinition {
  /** Name of the mode this one inherits from. */
  base?: string;
  /** Fallback decision; inherits from the base when unset. */
  default?: Decision;
  /** Tool rules; see resolveMode for how these merge with the base's. */
  tools?: Record<string, ToolPolicy>;
  /** Exclude from shift+tab cycling; reachable only via "/permissions <name>". */
  hidden?: boolean;
}

/** Derived mode data, computed at load time. No serialized counterpart. */
export interface ModesConfig {
  /** All valid mode names in definition order. */
  order: string[];
  /** Non-hidden mode names; shift+tab cycles through these. */
  cycle: string[];
  /** Fully resolved policy per mode name. */
  resolved: Record<string, PolicyConfig>;
}

/**
 * Loaded permissions config; mirrors the serialized format: the
 * top-level "mode" and "modes" keys become config.mode and
 * config.modes, and "groups" becomes config.groups. The policies in
 * config.modes.resolved are fully resolved against their base chains.
 */
export interface PermissionsConfig {
  /** Mode a session starts in; the top-level "mode" key. */
  mode: string;
  modes: ModesConfig;
  groups: GroupsConfig;
}

/** A tool-name pattern ("*" matches any characters) with its compiled regex. */
export interface ToolPattern {
  pattern: string;
  regex: RegExp;
}

/** One tool group as written in the config file. */
export interface GroupDefinition {
  /** One-line description for menus and listings. */
  description?: string;
  /** Tool name patterns claiming tools for this group; "*" is a wildcard. */
  tools: ToolPattern[];
  /** Patterns for read-classified tools. */
  read: ToolPattern[];
  /** Patterns for write-classified tools. */
  write: ToolPattern[];
  /** Level a session starts at. */
  default: GroupLevel;
  /** Argument rules applied to calls the group claims. */
  args?: ArgPolicy[];
  /** Whole-call guards applied to calls the group claims. */
  guards?: GuardPolicy[];
}

/** Parsed "groups" section of the config. */
export interface GroupsConfig {
  /** Group names in definition order; the first group claiming a tool wins. */
  order: string[];
  definitions: Record<string, GroupDefinition>;
}

/** Groups used when the config defines none. */
export const EMPTY_GROUPS: GroupsConfig = { order: [], definitions: {} };

/** Compile a tool-name pattern into an anchored regex; "*" matches any characters. */
export function toolPatternRegex(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

function matchesAnyPattern(patterns: ToolPattern[], name: string): boolean {
  return patterns.some((p) => p.regex.test(name));
}

/** Returns the first group whose "tools" patterns match the tool, in config order. */
function findGroup(toolName: string, groups: GroupsConfig): string | undefined {
  for (const name of groups.order) {
    if (matchesAnyPattern(groups.definitions[name].tools, toolName)) {
      return name;
    }
  }
  return undefined;
}

type ToolClass = "read" | "write" | "undeclared";

/** Classify a claimed tool against the group's "read"/"write" patterns. */
function classifyTool(toolName: string, group: GroupDefinition): ToolClass {
  if (matchesAnyPattern(group.read, toolName)) {
    return "read";
  }
  if (matchesAnyPattern(group.write, toolName)) {
    return "write";
  }
  return "undeclared";
}

/** Decide a claimed tool from its group level and class. */
function groupDecision(level: GroupLevel, toolClass: ToolClass): Decision {
  const allowed =
    level === "full" ||
    (level === "read" && toolClass === "read") ||
    (level === "write" && toolClass !== "undeclared");
  return level === "deny" ? "deny" : allowed ? "allow" : "ask";
}

/** Resolve the policy a group applies to a tool; undefined when no group claims it. */
function resolveGroupPolicy(
  toolName: string,
  groups: GroupsConfig,
  levels: Record<string, GroupLevel>,
): ResolvedPolicy | undefined {
  const name = findGroup(toolName, groups);
  if (name === undefined) {
    return undefined;
  }
  const group = groups.definitions[name];
  const level = levels[name] ?? group.default;
  const toolClass = classifyTool(toolName, group);
  return {
    entry: {
      policy: groupDecision(level, toolClass),
      ...(group.args === undefined ? {} : { args: group.args }),
      ...(group.guards === undefined ? {} : { guards: group.guards }),
    },
    rule: toolName,
    group: name,
  };
}

/** Resolve the policy a mode applies to a tool. */
export function resolveModePolicy(toolName: string, config: PolicyConfig): ResolvedPolicy | undefined {
  const exact = config.tools[toolName];
  if (exact) {
    return { entry: exact, rule: toolName };
  }
  const wildcard = config.wildcards.find((w) => w.regex.test(toolName));
  if (wildcard) {
    return { entry: wildcard.policy, rule: wildcard.pattern };
  }
  return undefined;
}

/** Resolve one call's policy. A group that claims the tool wins over the mode.
 * When nothing matches, the mode's default applies.
 */
export function resolveCallPolicy(
  toolName: string,
  config: PolicyConfig,
  groups: GroupsConfig,
  levels: Record<string, GroupLevel>,
): ResolvedPolicy {
  const group = resolveGroupPolicy(toolName, groups, levels);
  if (group !== undefined) {
    return group;
  }
  return (
    resolveModePolicy(toolName, config) ?? {
      entry: { policy: config.default },
      rule: "default",
    }
  );
}

/** Resolve and evaluate one call. */
export function decideCall(
  call: ToolCall,
  mode: PolicyConfig,
  groups: GroupsConfig,
  levels: Record<string, GroupLevel>,
): PolicyDecision {
  return evaluate(call.input, resolveCallPolicy(call.toolName, mode, groups, levels));
}

/** Look up a value in the tool input by dot path ("" matches the whole input). */
function valueAtPath(input: unknown, path: string): unknown {
  if (path === "") {
    return input;
  }
  let current: unknown = input;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

interface Matcher {
  path: string;
  regex: RegExp;
}

/** The text a rule's regex matches in the input, or undefined when it does not match. */
function matchText(rule: Matcher, input: unknown): string | undefined {
  const value = valueAtPath(input, rule.path);
  if (value === undefined) {
    return undefined;
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return rule.regex.exec(text)?.[0];
}

/** Returns a short label for a rule's regex, for denial messages and audit entries. */
function regexLabel(regex: RegExp): string {
  const source = regex.source;
  return source.length > 40 ? source.slice(0, 40) + "..." : source;
}

function pathLabel(path: string): string {
  return path === "" ? "<input>" : path;
}

/** Evaluate one call against its resolved policy. */
export function evaluate(input: unknown, resolved: ResolvedPolicy): PolicyDecision {
  for (const arg of resolved.entry.args ?? []) {
    if (matchText(arg, input) !== undefined) {
      return {
        decision: arg.policy,
        rule: `${resolved.rule}:${pathLabel(arg.path)}:${regexLabel(arg.regex)}`,
      };
    }
  }
  return { decision: resolved.entry.policy, rule: resolved.rule };
}

/** Evaluate a call's guards; undefined when no guard matches. */
export function evaluateGuards(
  input: unknown,
  resolved: ResolvedPolicy,
): PolicyDecision | undefined {
  for (const guard of resolved.entry.guards ?? []) {
    const firedOn = matchText(guard, input);
    if (firedOn !== undefined) {
      return {
        decision: guard.policy,
        rule: `${resolved.rule}:guard:${pathLabel(guard.path)}:${regexLabel(guard.regex)}`,
        firedOn,
      };
    }
  }
  return undefined;
}

/**
 * Merge a tool entry with the entry it inherits from; resolveMode
 * documents the merge rule.
 */
function mergeToolPolicy(top: ToolPolicy, bottom: ToolPolicy | undefined): ToolPolicy {
  const args = denyRulesFirst([...(top.args ?? []), ...(bottom?.args ?? [])]);
  const guards = denyRulesFirst([...(top.guards ?? []), ...(bottom?.guards ?? [])]);
  return {
    policy: top.policy,
    ...(args.length > 0 ? { args } : {}),
    ...(guards.length > 0 ? { guards } : {}),
  };
}

/**
 * Merge two tool maps per tool name with mergeToolPolicy, keeping the
 * top's key order and appending entries only the bottom defines, so a
 * top wildcard still precedes a bottom wildcard.
 */
function mergeToolMaps(
  top: Record<string, ToolPolicy>,
  bottom: Record<string, ToolPolicy>,
): Record<string, ToolPolicy> {
  const merged: Record<string, ToolPolicy> = {};
  for (const [name, policy] of Object.entries(top)) {
    merged[name] = mergeToolPolicy(policy, bottom[name]);
  }
  for (const [name, policy] of Object.entries(bottom)) {
    if (merged[name] === undefined) {
      merged[name] = policy;
    }
  }
  return merged;
}

/**
 * Merge a mode definition over a same-named definition it inherits
 * from: each top-level field, including "base", takes the top's value
 * when set, otherwise the bottom's, and "tools" merges per tool name
 * (see mergeToolMaps).
 */
export function mergeModeDefinition(
  top: ModeDefinition,
  bottom: ModeDefinition,
): ModeDefinition {
  return {
    base: top.base ?? bottom.base,
    default: top.default ?? bottom.default,
    hidden: top.hidden ?? bottom.hidden,
    tools: mergeToolMaps(top.tools ?? {}, bottom.tools ?? {}),
  };
}

/**
 * Resolve a mode definition against its base chain.
 *
 * The mode's own "default" replaces the base's. For tools, the two
 * entries are merged per tool name:
 * - a tool only one side mentions is used as-is;
 * - a tool both sides mention keeps the mode's tool-level policy, and
 *   concatenates args and guards with the mode's own rules first. Deny
 *   rules are evaluated first, so an own ask or allow rule shadows an
 *   inherited ask or allow rule that matches the same input, but not an
 *   inherited deny rule. Rules cannot be removed, only shadowed.
 *
 * Wildcard entries (keys containing "*") are kept in a separate
 * ordered list, the mode's own entries before its base's, so an own
 * wildcard shadows an inherited one that matches the same tool.
 * Exact entries always win over wildcards at evaluation time.
 *
 * A mode without a base starts from ask-everything. Throws on unknown
 * bases and inheritance cycles.
 */
export function resolveMode(
  definitions: Record<string, ModeDefinition>,
  name: string,
  seen: string[] = [],
): PolicyConfig {
  const definition = definitions[name];
  if (!definition) {
    throw new Error(`mode "${name}" is not defined`);
  }
  const chain = [...seen, name];
  if (seen.includes(name)) {
    throw new Error(`mode inheritance cycle: ${chain.join(" -> ")}`);
  }
  const base: PolicyConfig =
    definition.base === undefined
      ? { default: "ask", tools: {}, wildcards: [] }
      : resolveMode(definitions, definition.base, chain);

  const tools: Record<string, ToolPolicy> = { ...base.tools };
  const ownWildcards: WildcardToolPolicy[] = [];
  for (const [tool, own] of Object.entries(definition.tools ?? {})) {
    if (tool.includes("*")) {
      ownWildcards.push({
        pattern: tool,
        regex: toolPatternRegex(tool),
        policy: mergeToolPolicy(own, undefined),
      });
      continue;
    }
    tools[tool] = mergeToolPolicy(own, base.tools[tool]);
  }
  return {
    default: definition.default ?? base.default,
    tools,
    wildcards: [...ownWildcards, ...base.wildcards],
  };
}

/**
 * Resolve every mode definition and pick the initial mode. A mode that
 * fails to resolve (unknown base, inheritance cycle) is reported in
 * errors and dropped. Throws when no mode resolves; every caller layers
 * in the built-in modes, which always resolve.
 */
export function buildModesConfig(
  definitions: Record<string, ModeDefinition>,
  initialMode: string | undefined,
  errors: string[],
): { mode: string; modes: ModesConfig } {
  const order = Object.keys(definitions);
  const resolved: Record<string, PolicyConfig> = {};
  for (const name of order) {
    try {
      resolved[name] = resolveMode(definitions, name);
    } catch (err) {
      errors.push(`permissions.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const valid = order.filter((name) => resolved[name] !== undefined);
  if (valid.length === 0) {
    throw new Error("no usable modes: none of the given mode definitions resolved");
  }

  const cycle = valid.filter((name) => definitions[name].hidden !== true);

  let start = valid[0];
  if (initialMode !== undefined) {
    if (resolved[initialMode] !== undefined) {
      start = initialMode;
    } else {
      errors.push(
        `permissions.json: "mode" is not a defined mode (${initialMode}); using "${start}"`,
      );
    }
  }
  return { mode: start, modes: { order: valid, cycle, resolved } };
}
