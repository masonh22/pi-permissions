/**
 * Approval prompt UI for the permissions extension.
 *
 * TUI mode renders a custom dialog:
 * - Number keys (1-9) select and submit the matching option directly.
 * - Select up/down keys move between options.
 * - Enter submits the highlighted option.
 * - With "Deny" highlighted, typing a non-digit starts an inline reason;
 *   Enter denies with that reason (an empty reason falls back to the
 *   default message).
 * - Esc while typing goes back to the options.
 * - Esc at the options level denies with the default reason (fail closed).
 *
 * Non-TUI modes with a UI (e.g. RPC) fall back to a plain Allow/Deny
 * select dialog with no reason field.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  visibleWidth,
  wrapTextWithAnsi,
  type EditorTheme,
} from "@earendil-works/pi-tui";

export type Approval = { action: "allow" } | { action: "deny"; reason?: string };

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

/** Renders one argument value the way pi's collapsed tool-call preview does. */
function encodeValue(value: unknown): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(value) ?? String(value);
  } catch {
    encoded = String(value);
  }
  return encoded;
}

/** Formats arguments as key=value pairs joined by spaces, like pi's tool-call preview. */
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
  const pairs = entries.map(([key, value]) => `${key}=${encodeValue(value)}`);
  return pairs.join(" ");
}

/** Returns the tool's primary argument, or undefined when it is absent or not a string. */
function primaryArg(toolName: string, input: unknown): string | undefined {
  const primary = TOOL_INPUT_FIELDS[toolName];
  if (primary === undefined || typeof input !== "object" || input === null) {
    return undefined;
  }
  const value = (input as Record<string, unknown>)[primary];
  if (typeof value !== "string") {
    return undefined;
  }
  return value;
}

/** Returns a summary of the tool input, or null to render no input lines. */
function describeInput(toolName: string, input: unknown): string | null {
  if (NO_INPUT_TOOLS.has(toolName)) {
    return null;
  }
  if (input === undefined || input === null) {
    return "(no arguments)";
  }
  const primary = primaryArg(toolName, input);
  let text: string;
  if (primary !== undefined) {
    text = primary;
  } else {
    text = formatArgs(input);
  }
  if (text === "") {
    return "(no arguments)";
  }
  if (text.length > MAX_INPUT_CHARS) {
    text = text.slice(0, MAX_INPUT_CHARS - 3) + "...";
  }
  return text;
}

/** One selectable option in the dialog. */
interface PermissionOption {
  label: string;
  action: "allow" | "deny";
}

/** Options shown in the dialog, in display order. */
const OPTIONS: PermissionOption[] = [
  { label: "Allow", action: "allow" },
  { label: "Deny", action: "deny" },
];

/** Returns whether data is one printable character. */
function isPrintable(data: string): boolean {
  if (data.length !== 1) return false;
  const code = data.charCodeAt(0);
  return code >= 32 && code !== 127;
}

/** Returns whether data is a single digit 1-9 (option shortcut keys). */
function isOptionDigit(data: string): boolean {
  return data.length === 1 && data >= "1" && data <= "9";
}

function wrappedWithPrefix(lines: string[], prefix: string, text: string, width: number): void {
  const prefixWidth = visibleWidth(prefix);
  if (prefixWidth >= width) {
    lines.push(...wrapTextWithAnsi(prefix + text, width));
    return;
  }
  const wrapped = wrapTextWithAnsi(text, width - prefixWidth);
  const continuationPrefix = " ".repeat(prefixWidth);
  for (let i = 0; i < wrapped.length; i++) {
    lines.push(`${i === 0 ? prefix : continuationPrefix}${wrapped[i]}`);
  }
}

/**
 * Ask the user to approve or deny a tool call.
 * toolName: name of the tool being called.
 * input: the tool arguments as given by the model (not yet validated).
 */
export async function promptApproval(
  ctx: ExtensionContext,
  toolName: string,
  input: unknown,
): Promise<Approval> {
  const inputDescription = describeInput(toolName, input);

  if (ctx.mode !== "tui") {
    // Fallback for other UI modes: plain select dialog, no reason field.
    let message = `Allow ${toolName}?`;
    if (inputDescription !== null) {
      message += `\n\n${inputDescription}`;
    }
    const choice = await ctx.ui.select(message, [
      "Allow",
      "Deny",
    ]);
    return choice === "Allow" ? { action: "allow" } : { action: "deny" };
  }

  const result = await ctx.ui.custom<Approval | null>((tui, theme, keybindings, done) => {
    const titleLines = [`Allow ${toolName}?`];
    if (inputDescription !== null) {
      titleLines.push(...inputDescription.split("\n"));
    }
    let optionIndex = 0;
    let editMode = false;
    let cachedLines: string[] | undefined;

    const editorTheme: EditorTheme = {
      borderColor: (s) => theme.fg("accent", s),
      selectList: {
        selectedPrefix: (t) => theme.fg("accent", t),
        selectedText: (t) => theme.fg("accent", t),
        description: (t) => theme.fg("muted", t),
        scrollInfo: (t) => theme.fg("dim", t),
        noMatch: (t) => theme.fg("warning", t),
      },
    };
    const editor = new Editor(tui, editorTheme);

    editor.onSubmit = (value) => {
      const reason = value.trim();
      done({ action: "deny", reason: reason || undefined });
    };

    const refresh = () => {
      cachedLines = undefined;
      tui.requestRender();
    };

    function handleInput(data: string): void {
      if (editMode) {
        // While typing a reason, everything goes to the editor except the
        // select cancel key(s), which return to the options.
        if (keybindings.matches(data, "tui.select.cancel")) {
          editMode = false;
          editor.setText("");
          refresh();
          return;
        }
        editor.handleInput(data);
        refresh();
        return;
      }

      // Navigation and confirm/cancel follow the user's configured
      // tui.select.* keybindings (e.g. ctrl+p / ctrl+n), like built-in
      // select dialogs.
      if (keybindings.matches(data, "tui.select.up")) {
        optionIndex = Math.max(0, optionIndex - 1);
        refresh();
        return;
      }
      if (keybindings.matches(data, "tui.select.down")) {
        optionIndex = Math.min(OPTIONS.length - 1, optionIndex + 1);
        refresh();
        return;
      }

      if (keybindings.matches(data, "tui.select.confirm")) {
        submit(optionIndex);
        return;
      }

      if (keybindings.matches(data, "tui.select.cancel")) {
        // Fail closed: cancel means deny with the default reason.
        done(null);
        return;
      }

      // Number keys select and submit the matching option directly.
      if (isOptionDigit(data)) {
        const index = data.charCodeAt(0) - "1".charCodeAt(0);
        if (index < OPTIONS.length) {
          submit(index);
        }
        return;
      }

      // Start typing a reason directly while a deny option is highlighted.
      if (OPTIONS[optionIndex].action === "deny" && isPrintable(data)) {
        editMode = true;
        editor.handleInput(data);
        refresh();
      }
    }

    /** Submit an option by index. Denials via shortcut carry no reason. */
    function submit(index: number): void {
      const action = OPTIONS[index].action;
      if (action === "deny") {
        done({ action: "deny" });
      } else {
        done({ action: "allow" });
      }
    }

    function render(width: number): string[] {
      if (cachedLines) return cachedLines;

      const lines: string[] = [];
      const w = Math.max(1, width);

      lines.push(theme.fg("accent", "-".repeat(w)));
      for (let i = 0; i < titleLines.length; i++) {
        const line = titleLines[i];
        if (i === 0) {
          wrappedWithPrefix(lines, " ", theme.fg("text", line), w);
        } else {
          wrappedWithPrefix(lines, " ", theme.fg("muted", line), w);
        }
      }
      lines.push("");

      for (let i = 0; i < OPTIONS.length; i++) {
        const selected = i === optionIndex;
        const editing = OPTIONS[i].action === "deny" && editMode;
        const prefix = selected ? theme.fg("accent", "> ") : "  ";
        const label = `${i + 1}. ${OPTIONS[i].label}${editing ? " (reason below)" : ""}`;
        const color = selected || editing ? "accent" : "text";
        wrappedWithPrefix(lines, prefix, theme.fg(color, label), w);
      }

      if (editMode) {
        lines.push("");
        wrappedWithPrefix(lines, " ", theme.fg("muted", "Reason (optional):"), w);
        for (const line of editor.render(Math.max(1, w - 2))) {
          lines.push(` ${line}`);
        }
      }

      lines.push("");
      if (editMode) {
        wrappedWithPrefix(lines, " ", theme.fg("dim", "Enter to deny - Esc to go back"), w);
      } else {
        wrappedWithPrefix(
          lines,
          " ",
          theme.fg("dim", "1/2 or Enter select - type on Deny for a reason - Esc denies"),
          w,
        );
      }
      lines.push(theme.fg("accent", "-".repeat(w)));

      cachedLines = lines;
      return lines;
    }

    return {
      render,
      invalidate: () => {
        cachedLines = undefined;
      },
      handleInput,
    };
  });

  if (result === null) {
    return { action: "deny" };
  }
  return result;
}
