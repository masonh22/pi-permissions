/**
 * Bash adapter: split a command line into the simple commands it runs,
 * check each command, and expose the gate's splitter.
 */

import type { BashToolInput } from "@earendil-works/pi-coding-agent";
import { forEachChild, parse, type Command, type ParsedScript, type SyntaxNode } from "unbash";
import type { SplitResult, ToolCall } from "./policy.ts";

/** One simple command of a bash command line. */
export interface BashCommand {
  /** Command text, trimmed. */
  text: string;
  /** Node for the command, for built-in checks. */
  node: SyntaxNode;
}

/** Result of splitting a bash command line. */
export interface BashSplit {
  /** Simple commands in source order. */
  commands: BashCommand[];
  /** Error messages from the command line and any nested script. */
  errors: string[];
}

/** Split a bash command line into the simple commands it runs. */
export function splitBashCommand(command: string): BashSplit {
  const commands: BashCommand[] = [];
  const errors: string[] = [];

  let script: ParsedScript;
  try {
    script = parse(command);
  } catch (error) {
    return { commands: [], errors: [error instanceof Error ? error.message : String(error)] };
  }

  const report = (node: SyntaxNode, source: string): void => {
    const text = source.slice(node.pos, node.end).trim();
    if (text !== "") {
      commands.push({ text, node });
    }
  };

  const walk = (node: SyntaxNode, source: string): void => {
    if (node.type === "Script") {
      errors.push(...(node.errors ?? []).map((error) => error.message));
      // An escaped-backtick substitution gets its own Script with a decoded
      // source string; its descendants' positions index that string.
      const scriptSource = node.source ?? source;
      for (const statement of node.commands) {
        walk(statement, scriptSource);
      }
      return;
    }

    if (node.type === "Command") {
      report(node, source);
    }
    forEachChild(node, (child) => walk(child, source));
  };

  walk(script, command);
  return { commands, errors };
}

/** Shells that read a script from stdin when invoked without a script operand. */
const SHELL_NAMES = new Set([
  "sh",
  "bash",
  "dash",
  "ash",
  "zsh",
  "ksh",
  "ksh93",
  "mksh",
  "pdksh",
  "yash",
  "posh",
  "fish",
  "csh",
  "tcsh",
  "rbash",
]);

/** Short shell options that take the next word as their argument. */
const SHORT_OPTIONS_WITH_ARGUMENT = new Set(["c", "o", "O"]);

/** Long shell options that take the next word as their argument. */
const LONG_OPTIONS_WITH_ARGUMENT = new Set(["--rcfile", "--init-file"]);

/** Script operands that name the shell's stdin. */
const STDIN_SCRIPT_NAMES = new Set(["-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"]);

/** Returns whether the shell invocation reads its script from stdin. */
function shellReadsStdin(args: readonly string[]): boolean {
  let commandFlag = false;
  let stdinFlag = false;
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "--") {
      i++;
      break;
    }
    if (arg.startsWith("--")) {
      const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
      if (name === "--command") {
        commandFlag = true;
        i++;
        continue;
      }
      i += LONG_OPTIONS_WITH_ARGUMENT.has(name) && !arg.includes("=") ? 2 : 1;
      continue;
    }
    if (arg.startsWith("+") && arg.length > 1) {
      i++;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const cluster = arg.slice(1);
      if (cluster.includes("c")) {
        commandFlag = true;
      }
      if (cluster.includes("s")) {
        stdinFlag = true;
      }
      i += SHORT_OPTIONS_WITH_ARGUMENT.has(cluster[cluster.length - 1]) ? 2 : 1;
      continue;
    }
    if (STDIN_SCRIPT_NAMES.has(arg)) {
      if (commandFlag) {
        i++;
        continue;
      }
      return true;
    }
    if (stdinFlag) {
      i++;
      continue;
    }
    // The first operand names a script file.
    return false;
  }
  if (commandFlag) {
    return false;
  }
  return stdinFlag || i >= args.length;
}

/** Returns the reason a built-in check rejects the command, if any. */
function hardDenyReason(node: SyntaxNode): string | undefined {
  if (node.type !== "Command") {
    return undefined;
  }
  const name = node.name?.value;
  if (name === undefined) {
    return undefined;
  }
  const shell = name.slice(name.lastIndexOf("/") + 1);
  if (!SHELL_NAMES.has(shell)) {
    return undefined;
  }
  const args = node.args.flatMap((arg) => (arg.type === "Word" ? [arg.value] : []));
  return shellReadsStdin(args) ? `${shell} reads commands from stdin` : undefined;
}

/**
 * Most commands in one call that are judged command by command. Past this
 * count the split counts as incomplete.
 */
const MAX_SPLIT_COMMANDS = 24;

/** Split a bash call into the simple commands it runs. */
export function splitBashCall(call: ToolCall): SplitResult | undefined {
  if (typeof call.input !== "object" || call.input === null) {
    return undefined;
  }
  const input = call.input as BashToolInput;
  if (typeof input.command !== "string") {
    return undefined;
  }

  const line = input.command;
  const split = splitBashCommand(line);
  if (split.errors.length > 0) {
    return { calls: [], incomplete: `bash parse: ${split.errors[0]}` };
  }
  if (split.commands.length > MAX_SPLIT_COMMANDS) {
    return {
      calls: [],
      incomplete: `${split.commands.length} commands, more than ${MAX_SPLIT_COMMANDS}`,
    };
  }

  const total = split.commands.length;
  const calls = split.commands.map((command) => {
    const checkDenial = hardDenyReason(command.node);
    return {
      toolName: call.toolName,
      input: { ...input, command: command.text },
      subject: command.text,
      ...(total > 1 ? { parentSubject: line } : {}),
      ...(checkDenial === undefined ? {} : { checkDenial }),
    };
  });
  return { calls };
}

/** Commands longer than this prompt with a prefix regex ending in ".*". */
const MAX_ALWAYS_ALLOW_COMMAND_CHARS = 50;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface SimpleCommand {
  command: Command;
  name: SyntaxNode;
}

function simpleCommand(text: string): SimpleCommand | undefined {
  if (text.includes("\n") || text.includes("\r")) {
    return undefined;
  }
  let script: ParsedScript;
  try {
    script = parse(text);
  } catch {
    return undefined;
  }
  if ((script.errors?.length ?? 0) > 0 || script.commands.length !== 1) {
    return undefined;
  }
  const statement = script.commands[0];
  const command = statement.command;
  if (command.type !== "Command" || command.name === undefined) {
    return undefined;
  }
  if (command.redirects.some((redirect) => redirect.type === "HereDoc")) {
    return undefined;
  }
  return { command, name: command.name };
}

interface TokenBoundary {
  pos: number;
  end: number;
}

/**
 * Build the default always-allow regex for one simple bash command.
 * Commands up to the character limit match literally. Longer commands
 * match the longest prefix of complete argument tokens that fits,
 * followed by ".*". Returns undefined when no safe rule can be made.
 */
export function buildAlwaysAllowRegex(command: string): string | undefined {
  const text = command.trim();
  if (text === "") {
    return undefined;
  }
  const simple = simpleCommand(text);
  if (simple === undefined) {
    return undefined;
  }
  const { command: node, name } = simple;

  if (text.length <= MAX_ALWAYS_ALLOW_COMMAND_CHARS) {
    return `^${escapeRegex(text)}$`;
  }

  const tokens: TokenBoundary[] = [
    { pos: name.pos, end: name.end },
    ...node.prefix.map((item) => ({ pos: item.pos, end: item.end })),
    ...node.suffix.map((item) => ({ pos: item.pos, end: item.end })),
  ]
    .filter((token) => token.end > token.pos)
    .sort((a, b) => a.pos - b.pos);

  const nameIndex = tokens.findIndex(
    (token) => token.pos === name.pos && token.end === name.end,
  );
  if (nameIndex === -1) {
    return undefined;
  }

  let chosenIndex = -1;
  for (let i = nameIndex; i < tokens.length; i++) {
    if (tokens[i].end <= MAX_ALWAYS_ALLOW_COMMAND_CHARS) {
      chosenIndex = i;
    } else {
      break;
    }
  }
  if (chosenIndex === -1 || chosenIndex === tokens.length - 1) {
    return undefined;
  }

  const nextPos = tokens[chosenIndex + 1].pos;
  const prefix = text.slice(0, nextPos);
  if (prefix.length === 0) {
    return undefined;
  }
  return `^${escapeRegex(prefix)}.*`;
}
