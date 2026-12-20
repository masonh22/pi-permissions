/**
 * Approval prompt for a tool call. TUI mode renders a custom Allow/Always
 * allow/Deny dialog with a denial reason and regex editor; other UI modes
 * use a plain select.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  visibleWidth,
  wrapTextWithAnsi,
  type EditorTheme,
} from "@earendil-works/pi-tui";
import { describeInput } from "./tool-input.ts";

export type Approval =
  | { action: "allow" }
  | { action: "always-allow"; regex: string }
  | { action: "deny"; reason?: string };

/** One selectable option in the dialog. */
interface PermissionOption {
  label: string;
  action: "allow" | "always-allow" | "deny";
}

/** Options shown in the dialog, in display order. */
function optionsFor(request: ApprovalRequest): PermissionOption[] {
  const options: PermissionOption[] = [{ label: "Allow", action: "allow" }];
  if (request.alwaysAllowRegex !== undefined) {
    options.push({ label: "Always allow", action: "always-allow" });
  }
  options.push({ label: "Deny", action: "deny" });
  return options;
}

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

/** What the approval prompt shows. */
export interface ApprovalRequest {
  /** Name of the tool being called. */
  toolName: string;
  /** Tool arguments as given by the model (not yet validated). */
  input: unknown;
  /** Heading line; defaults to `Allow <toolName>?`. */
  title?: string;
  /** Whether to show the tool argument under the heading; defaults to true. */
  showInput?: boolean;
  /** Optional line under the argument, naming the command line the prompt covers. */
  note?: string;
  /** Default regex for an "Always allow" option; omitted when it is unavailable. */
  alwaysAllowRegex?: string;
}

/** Ask the user to approve or deny a tool call. */
export async function promptApproval(
  ctx: ExtensionContext,
  request: ApprovalRequest,
): Promise<Approval> {
  const title = request.title ?? `Allow ${request.toolName}?`;
  const inputDescription =
    request.showInput === false ? null : describeInput(request.toolName, request.input);
  const options = optionsFor(request);

  if (ctx.mode !== "tui") {
    // Fallback for other UI modes: plain select dialog, no reason field.
    let message = title;
    if (inputDescription !== null) {
      message += `\n\n${inputDescription}`;
    }
    if (request.note !== undefined) {
      message += `\n\n${request.note}`;
    }
    const choice = await ctx.ui.select(
      message,
      options.map((option) => option.label),
    );
    if (choice === "Allow") {
      return { action: "allow" };
    }
    if (choice === "Always allow" && request.alwaysAllowRegex !== undefined) {
      return { action: "always-allow", regex: request.alwaysAllowRegex };
    }
    return { action: "deny" };
  }

  const result = await ctx.ui.custom<Approval | null>((tui, theme, keybindings, done) => {
    const titleLines = [title];
    if (inputDescription !== null) {
      titleLines.push(...inputDescription.split("\n"));
    }
    let optionIndex = 0;
    let editMode: "deny" | "always-allow" | null = null;
    let errorMessage: string | undefined;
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
      if (editMode === "always-allow") {
        const regex = value.trim();
        if (regex === "") {
          errorMessage = "Regex cannot be empty";
          refresh();
          return;
        }
        try {
          new RegExp(regex);
        } catch (err) {
          errorMessage = `Invalid regex: ${err instanceof Error ? err.message : String(err)}`;
          refresh();
          return;
        }
        done({ action: "always-allow", regex });
        return;
      }
      const reason = value.trim();
      done({ action: "deny", reason: reason || undefined });
    };

    const refresh = () => {
      cachedLines = undefined;
      tui.requestRender();
    };

    function handleInput(data: string): void {
      if (editMode !== null) {
        // While editing, everything goes to the editor except the select
        // cancel key(s), which return to the options.
        if (keybindings.matches(data, "tui.select.cancel")) {
          editMode = null;
          errorMessage = undefined;
          editor.setText("");
          refresh();
          return;
        }
        errorMessage = undefined;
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
        optionIndex = Math.min(options.length - 1, optionIndex + 1);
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
        if (index < options.length) {
          submit(index);
        }
        return;
      }

      // Start typing a reason directly while a deny option is highlighted.
      if (options[optionIndex].action === "deny" && isPrintable(data)) {
        editMode = "deny";
        errorMessage = undefined;
        editor.setText("");
        editor.handleInput(data);
        refresh();
      }
    }

    /** Submit an option by index. Denials via shortcut carry no reason. */
    function submit(index: number): void {
      const action = options[index].action;
      if (action === "deny") {
        done({ action: "deny" });
      } else if (action === "always-allow") {
        editMode = "always-allow";
        errorMessage = undefined;
        editor.setText(request.alwaysAllowRegex ?? "");
        refresh();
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
      if (request.note !== undefined) {
        wrappedWithPrefix(lines, " ", theme.fg("dim", request.note), w);
      }
      lines.push("");

      for (let i = 0; i < options.length; i++) {
        const selected = i === optionIndex;
        const action = options[i].action;
        const editing = editMode === action;
        const prefix = selected ? theme.fg("accent", "> ") : "  ";
        const suffix = editing ? (action === "deny" ? " (reason below)" : " (regex below)") : "";
        const label = `${i + 1}. ${options[i].label}${suffix}`;
        const color = selected || editing ? "accent" : "text";
        wrappedWithPrefix(lines, prefix, theme.fg(color, label), w);
      }

      if (editMode !== null) {
        lines.push("");
        const editorLabel = editMode === "deny" ? "Reason (optional):" : "Rule regex:";
        wrappedWithPrefix(lines, " ", theme.fg("muted", editorLabel), w);
        for (const line of editor.render(Math.max(1, w - 2))) {
          lines.push(` ${line}`);
        }
        if (editMode === "always-allow" && errorMessage !== undefined) {
          wrappedWithPrefix(lines, " ", theme.fg("error", errorMessage), w);
        }
      }

      lines.push("");
      if (editMode !== null) {
        const help = editMode === "deny"
          ? "Enter to deny - Esc to go back"
          : "Enter to save - Esc to go back";
        wrappedWithPrefix(lines, " ", theme.fg("dim", help), w);
      } else {
        const digits = options.map((_, index) => index + 1).join("/");
        wrappedWithPrefix(
          lines,
          " ",
          theme.fg("dim", `${digits} or Enter select - type on Deny for a reason - Esc denies`),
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
