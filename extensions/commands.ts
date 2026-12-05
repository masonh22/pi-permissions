/**
 * The /permissions command, its shortcuts, and the interactive menu.
 */

import { Container, SettingsList, Text, type SettingItem } from "@earendil-works/pi-tui";
import {
  getSettingsListTheme,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  GROUP_LEVELS,
  isGroupLevel,
  type GroupLevel,
  type ToolPattern,
} from "./policy.ts";
import type { PermissionsState } from "./state.ts";

export function registerPermissionsUi(pi: ExtensionAPI, state: PermissionsState): void {
  pi.registerShortcut("shift+tab", {
    description: "Cycle permissions mode",
    handler: (ctx) => state.cycleMode(ctx),
  });

  pi.registerShortcut("ctrl+shift+p", {
    description: "Open permissions menu",
    handler: (ctx) => showMenu(ctx),
  });

  const describeGroup = (name: string): string => {
    const group = state.config.groups.definitions[name];
    const level = state.groupLevels[name];
    const suffix = level === group.default ? "" : ` (default: ${group.default})`;
    return `${name}: ${level}${suffix} [${group.tools.map((t) => t.pattern).join(", ")}]`;
  };

  const groupsCommand = (tokens: string[], ctx: ExtensionContext): void => {
    const order = state.config.groups.order;

    if (tokens.length === 0) {
      if (order.length === 0) {
        ctx.ui.notify("permissions: no groups configured", "info");
        return;
      }
      const lines = order.map((name) => describeGroup(name));
      ctx.ui.notify(`permissions groups:\n${lines.join("\n")}`, "info");
      return;
    }

    const name = tokens[0];
    if (!order.includes(name)) {
      ctx.ui.notify(
        `permissions: unknown group "${name}" (available: ${order.join(", ")})`,
        "warning",
      );
      return;
    }

    if (tokens.length === 1) {
      const group = state.config.groups.definitions[name];
      const list = (patterns: ToolPattern[]) =>
        patterns.length > 0 ? patterns.map((p) => p.pattern).join(", ") : "(none)";
      ctx.ui.notify(
        `permissions group ${describeGroup(name)}\n` +
          `read tools: ${list(group.read)}\n` +
          `write tools: ${list(group.write)}`,
        "info",
      );
      return;
    }

    if (tokens.length > 2) {
      ctx.ui.notify(
        `usage: /permissions groups ${name} <${GROUP_LEVELS.join("|")}>`,
        "warning",
      );
      return;
    }

    const level = tokens[1];
    if (!isGroupLevel(level)) {
      ctx.ui.notify(`permissions: level must be one of ${GROUP_LEVELS.join(", ")}`, "warning");
      return;
    }
    state.setGroupLevel(name, level, ctx);
  };

  /** Shows an interactive settings list for the mode and group levels (TUI only). */
  const showMenu = async (ctx: ExtensionContext): Promise<void> => {
    await ctx.ui.custom((tui, theme, _keybindings, done) => {
      const items: SettingItem[] = [
        {
          id: "mode",
          label: "mode",
          description: "Permissions mode",
          currentValue: state.activeMode,
          values: state.config.modes.order,
        },
        ...state.config.groups.order.map((name) => {
          const group = state.config.groups.definitions[name];
          return {
            id: `group:${name}`,
            label: name,
            description: group.description ?? group.tools.map((t) => t.pattern).join(", "),
            currentValue: state.groupLevels[name],
            values: [...GROUP_LEVELS],
          } satisfies SettingItem;
        }),
      ];

      const list = new SettingsList(
        items,
        Math.min(items.length + 2, 15),
        getSettingsListTheme(),
        (id, newValue) => {
          if (id === "mode") {
            state.setMode(newValue, ctx, false);
          } else {
            state.setGroupLevel(id.slice("group:".length), newValue as GroupLevel, ctx, false);
          }
        },
        () => done(undefined),
      );

      const container = new Container();
      container.addChild(new Text(theme.fg("accent", theme.bold("Permissions")), 0, 0));
      container.addChild(new Text("", 0, 0));
      container.addChild(list);

      return {
        // Let PageUp/PageDown page the list instead of scrolling the
        // fullscreen transcript.
        capturesViewportInput: list.capturesViewportInput,
        render(width: number) {
          return container.render(width);
        },
        invalidate() {
          container.invalidate();
        },
        handleInput(data: string) {
          list.handleInput?.(data);
          tui.requestRender();
        },
      };
    });
  };

  pi.registerCommand("permissions", {
    description: "Permissions menu; switch mode or set a group level",
    handler: async (args, ctx) => {
      const tokens = args.trim().split(/\s+/).filter(Boolean);

      if (tokens.length === 0) {
        // TUI gets the interactive menu; other modes cycle so RPC
        // mode switching stays scriptable.
        if (ctx.mode === "tui") {
          await showMenu(ctx);
        } else {
          state.cycleMode(ctx);
        }
        return;
      }

      // The literal "groups" always routes to the groups subcommand;
      // a mode with that name is shadowed.
      if (tokens[0] === "groups") {
        groupsCommand(tokens.slice(1), ctx);
        return;
      }

      if (tokens.length > 1) {
        ctx.ui.notify(
          "usage: /permissions [mode] | /permissions groups [name [level]]",
          "warning",
        );
        return;
      }

      // config.modes.order includes hidden modes; they are
      // explicit-switch only.
      const name = tokens[0];
      const order = state.config.modes.order;
      if (!order.includes(name)) {
        ctx.ui.notify(
          `permissions: unknown mode "${name}" (available: ${order.join(", ")})`,
          "warning",
        );
        return;
      }
      state.setMode(name, ctx);
    },
  });
}
