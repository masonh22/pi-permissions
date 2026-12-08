# Pi Permissions

A pi extension that gates every tool call through a policy that allows the
call, asks the user, or denies it.

## Configuration

Rules live in `<agent-dir>/permissions.json`, where `<agent-dir>` is pi's
agent directory (`$PI_CODING_AGENT_DIR`, or `~/.config/pi/agent` when unset).
See `permissions.example.json` for a complete example. A missing file uses
the built-in modes in `extensions/defaults.ts`. Invalid entries are reported
and dropped; the rest of the file still applies.

```json
{
  "mode": "read",
  "modes": {
    "read": {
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
with the mode's own rules first. A `hidden` mode is left out of the shift+tab
cycle but can still be selected by name.

### Tool rules

A tool entry has a `policy` of `allow`, `ask`, or `deny`, and optional `args`
and `guards` rules.

- `args` rules decide a call; the first matching rule wins.
- `guards` rules can only deny or ask, and see the input before a bash split.
- `path` is a dot path into the tool input; an empty path matches the whole
  input as JSON.
- `regex` matches the value at that path without anchoring.

Exact tool names win over wildcards; wildcard entries are tested in order and
the first match wins. Within the matched entry, `args` rules are tested in
order, then the entry's `policy` applies. When nothing matches, the mode's
`default` applies.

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
individual commands.

## Controls

- `shift+tab` cycles through non-hidden modes.
- `ctrl+shift+p` opens the permissions menu.
- `/permissions` opens the menu in TUI mode and cycles modes elsewhere.
- `/permissions <mode>` switches to any mode, including hidden ones.
- `/permissions groups` lists groups.
- `/permissions groups <name> <level>` sets a group level.

The active mode and any groups off their default level appear in the status
row and are restored when a session resumes. pi reserves `shift+tab` for
`app.thinking.cycle` unless `keybindings.json` rebinds that action.

## Built-in modes

With no config file:

- `read` asks by default. It allows `read`, `grep`, `find`, `ls`, `tool_search`,
  and `codemode`; it asks for `bash` and `powershell`, with arg rules that
  allow read-only `bash` commands.
- `write` inherits `read` and also allows `write` and `edit`.
- `full` allows every call, except that the built-in check denies a bash
  command where a shell reads its script from stdin, such as `curl ... | sh`.
  `full` is hidden, so `shift+tab` skips it; `/permissions full` switches to it.
