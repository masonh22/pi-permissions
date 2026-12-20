# Pi Permissions

A pi extension that gates every tool call through a policy that allows the
call, asks the user, or denies it.

## Configuration

Rules live in two files:

- `<agent-dir>/permissions.json`, where `<agent-dir>` is pi's agent directory
  (`$PI_CODING_AGENT_DIR`, or `~/.pi/agent` when unset).
- `<cwd>/.pi/permissions.json`, the project file, in the same place pi reads a
  project's `settings.json` and `mcp.json`.

The built-in modes in `extensions/defaults.ts` are always defined. The agent
file layers over them, and the project file layers over the result. A mode
that repeats a name below it shadows that mode, or inherits from it when its
`base` names the mode itself (see Modes). The later file that sets `mode`
picks the initial mode. `groups` replaces the groups below it whole when
present, and is kept when absent. Invalid entries are reported and dropped.

```json
{
  "mode": "read",
  "modes": {
    "read": {
      "base": "read",
      "default": "ask",
      "tools": {
        "bash": {
          "policy": "ask",
          "args": [
            { "path": "command", "regex": "^git ", "policy": "allow" }
          ],
          "guards": [
            { "path": "command", "regex": "\\|\\s*sh\\b", "policy": "deny" }
          ]
        },
        "mcp__github__*": { "policy": "ask" }
      }
    },
    "write": {
      "base": "read",
      "tools": {
        "write": { "policy": "allow" },
        "edit": { "policy": "allow" }
      }
    },
    "deploy": {
      "base": "write",
      "hidden": true
    }
  },
  "groups": {
    "notion": {
      "description": "Notion workspace",
      "tools": ["mcp__notion__*"],
      "read": ["mcp__notion__get_*"],
      "write": ["mcp__notion__update_*"],
      "default": "read"
    }
  }
}
```

### Modes

`mode` names the mode a session starts in; when unset, the first defined mode
is used. A mode can inherit from another mode with `base`. Values set in a
mode replace the base's, except `args` and `guards`, which are concatenated
with the mode's own rules first. Deny rules evaluate before ask and allow
rules, so a mode's allow rule does not override an inherited deny rule. A
`hidden` mode is left out of the shift+tab cycle but can still be selected
by name.

A file mode whose `base` names the mode itself inherits the mode of that name
below it (the built-in mode, or the agent file's mode for a project entry).
The two definitions merge: fields the file's mode leaves unset keep the lower
mode's values, and tool entries merge per tool name the same way `base` merges
them, with the file's `args` and `guards` first. The merged mode then continues
from the lower mode's own base, if it has one.

```json
{
  "modes": {
    "read": {
      "base": "read",
      "tools": {
        "bash": {
          "policy": "ask",
          "args": [{ "path": "command", "regex": "^npm (test|run)\\b", "policy": "allow" }]
        }
      }
    },
    "strict-read": {
      "default": "deny"
    }
  }
}
```

Here `read` keeps the built-in tool entries and bash rules, and its
`npm test` rule is tested before the built-in ask and allow rules. Built-in
deny rules still evaluate first. `strict-read` is a new mode, so it starts
from an empty definition.

A file mode that repeats a name below it without naming itself in `base`
replaces that mode outright. Naming the mode itself in `base` when no mode of
that name exists below is an error; the definition is dropped.

Mode order is project, then agent, then built-in; the first mode starts a
session when no file sets `mode`. A built-in mode that bases on a shadowed
name sees the file's definition: the built-in `write` bases on `read`, so a
file `read` that inherits its built-in adds its rules to `write` as well.

### Tool rules

A tool entry has a `policy` of `allow`, `ask`, or `deny`, and optional `args`
and `guards` rules.

- `args` rules decide a call. Loading and merging sort deny rules first,
  preserving the listed order within each policy. The first matching rule
  wins.
- `guards` rules can only deny or ask, and see the input before a bash split.
  Deny guards are sorted before ask guards.
- `path` is a dot path into the tool input; an empty path matches the whole
  input as JSON.
- `regex` matches the value at that path without anchoring.

Exact tool names win over wildcards; wildcard entries are tested in order and
the first match wins. Within the matched entry, all `args` deny rules are
tested first, then the remaining `args` rules are tested in order, then the
entry's `policy` applies. When nothing matches, the mode's `default` applies.
An allow or ask rule cannot override a deny rule in the same merged entry;
to remove an inherited deny rule, shadow the mode definition.

### Groups

A group claims tools with its `tools` patterns. The first group in config
order that matches a tool name wins, and a tool claimed by a group never
reaches the mode policy. A group level decides each claimed call:

- `deny`: deny every call.
- `ask`: ask for every call.
- `read`: allow read tools, ask for the rest.
- `write`: allow read and write tools, ask for undeclared tools.
- `full`: allow every call.

Tools that match the group's `tools` patterns but neither `read` nor `write`
are undeclared. A group can also carry `args` and `guards`, which apply to
every call it claims.

## Bash

The gate splits a bash command line into its simple commands and judges each
one as its own call, so rules for `git diff` and `head` allow
`git diff | head`. An incomplete split, from a parse error or from more than
24 commands, asks for the whole line. A built-in check denies a shell that
reads its script from stdin, such as `curl ... | sh`.

For a split call, any denied command blocks the call before any prompt. A
guard ask prompts once for the whole line and suppresses asks for the
individual commands. Approval prompts for bash commands also offer
"Always allow", which adds an allow rule for the prompted command to the
project permissions file for the current mode.

## Controls

- `shift+tab` cycles through non-hidden modes.
- `ctrl+shift+p` opens the permissions menu.
- `/permissions` opens the menu in TUI mode and cycles modes elsewhere.
- `/permissions <mode>` switches to any mode, including hidden ones.
- `/permissions groups` lists groups.
- `/permissions groups <name> <level>` sets a group level.

The active mode and any groups off their default level appear in the status
row. pi reserves `shift+tab` for `app.thinking.cycle` unless `keybindings.json`
rebinds that action.

## Sessions in one process

All sessions in a process share one permission state. The first session to
start initializes the active mode and group levels from configuration. Sessions
started while that state is active use the same mode and group levels, and
changes made in any active session update all sessions immediately. The state
is discarded when the last active session shuts down, so the next session
starts fresh from configuration.

Approval prompts include the session name when one is set.

## Built-in modes

These modes are always defined, below both config files.

- `read` asks by default. It allows `read`, `grep`, `find`, `ls`, `tool_search`,
  and `codemode`; it asks for `bash` and `powershell`, with arg rules that
  allow read-only `bash` commands.
- `write` inherits `read` and also allows `write` and `edit`.
- `full` allows every call, except that the built-in check denies a bash
  command where a shell reads its script from stdin, such as `curl ... | sh`.
  `full` is hidden, so `shift+tab` skips it; `/permissions full` switches to it.
