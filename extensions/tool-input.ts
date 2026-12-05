/** Formatting helpers for tool input and command text shown to the user. */

/** Maximum characters of a command shown in a denial message or audit entry. */
const MAX_COMMAND_CHARS = 120;

/** Maximum characters of formatted input shown in the approval prompt. */
const MAX_INPUT_CHARS = 100;

/** Tools whose approval prompt shows only the tool name. */
const NO_INPUT_TOOLS = new Set(["codemode"]);

/** Maps a tool name to the argument shown in its approval prompt. */
const TOOL_INPUT_FIELDS: Record<string, string> = {
  bash: "command",
  edit: "path",
  read: "path",
  write: "path",
};

/** Flatten a command to one line and shorten it. */
export function summarizeCommand(command: string): string {
  const flat = command.replace(/\s+/g, " ").trim();
  return flat.length > MAX_COMMAND_CHARS ? flat.slice(0, MAX_COMMAND_CHARS - 3) + "..." : flat;
}

/** Shortened command text, quoted for a message. */
export function quotedCommand(command: string): string {
  return JSON.stringify(summarizeCommand(command));
}

function encodeValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatArgs(input: unknown): string {
  let entries: [string, unknown][];
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    entries = Object.entries(input);
  } else {
    entries = [["args", input]];
  }
  if (entries.length === 0) {
    return "";
  }
  return entries.map(([key, value]) => `${key}=${encodeValue(value)}`).join(" ");
}

function primaryArg(toolName: string, input: unknown): string | undefined {
  const primary = TOOL_INPUT_FIELDS[toolName];
  if (primary === undefined || typeof input !== "object" || input === null) {
    return undefined;
  }
  const value = (input as Record<string, unknown>)[primary];
  return typeof value === "string" ? value : undefined;
}

/** Returns a summary of the tool input, or null to render no input lines. */
export function describeInput(toolName: string, input: unknown): string | null {
  if (NO_INPUT_TOOLS.has(toolName)) {
    return null;
  }
  if (input === undefined || input === null) {
    return "(no arguments)";
  }
  const primary = primaryArg(toolName, input);
  let text = primary ?? formatArgs(input);
  if (text === "") {
    return "(no arguments)";
  }
  if (text.length > MAX_INPUT_CHARS) {
    text = text.slice(0, MAX_INPUT_CHARS - 3) + "...";
  }
  return text;
}
