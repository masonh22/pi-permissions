/**
 * Built-in modes and bash rules, used when the config file is missing or
 * unusable. See README.md for what these modes allow.
 */

import {
  buildModesConfig,
  EMPTY_GROUPS,
  type ArgPolicy,
  type Decision,
  type GuardPolicy,
  type ModeDefinition,
  type ModesConfig,
  type PermissionsConfig,
} from "./policy.ts";

function bashArg(policy: Decision, regex: RegExp): ArgPolicy {
  return { path: "command", regex, policy };
}

/**
 * Bash arg rules for the built-in modes. Each rule sees one simple command
 * of a split command line. Denies come first, then asks, then allows, because
 * rules are first-match-wins.
 */
const READONLY_BASH_ARGS: ArgPolicy[] = [
  bashArg("deny", /(^|[|;&]\s*)(mkfs\w*|dd\s+if=)/),
  bashArg("deny", /(>|>>).*\.env\b/),

  bashArg("ask", /^sort\b.*(\s-[a-zA-Z]*o|\s--output|\s--compress-program)/),
  bashArg("ask", /^tree\b.*(\s-[a-zA-Z]*o|\s--output)/),
  bashArg("ask", /^find\b.*\s(-delete|-exec\w*|-ok\w*|-fprint\w*|-fls)\b/),
  bashArg("ask", /^rg\b.*\s--pre\b/),
  bashArg("ask", /^(fd|fdfind)\b.*(\s-[a-zA-Z]*[xX]|\s--exec\b)/),
  bashArg("ask", /^sed\b.*(\s-[a-zA-Z]*i|\s--in-place\b)/),
  bashArg("ask", /^sed\b.*(\s-[a-zA-Z]*f|\s--file\b)/),
  bashArg("ask", /^sed\b.*\bs([^\\\n;])(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z]*[wWeE]/),
  bashArg("ask", /^sed\b.*([\s'";{}0-9/])\s*[wW]\s+\S/),
  bashArg("ask", /^sed\b.*([\s'";{}0-9/])\s*[eE](\s+\S|\s*['";}])/),
  bashArg("ask", /^awk\b.*\bsystem\s*\(/),
  bashArg("ask", /^awk\b.*\|\s*(?:getline\b|")/),
  bashArg("ask", /^awk\b.*\b(?:print|printf)\b[^;\n{}]*?(?<!\|)\|(?!\|)/),
  bashArg("ask", /^awk\b.*@(?:include|load)\b/),
  bashArg("ask", /^awk\b.*(\s-[filopdEWg]|\s--(file|include|load|exec|dump-variables|profile|pretty-print|gen-pot))/),
  bashArg("ask", /^yq\b.*(\s-i\b|\s--inplace\b|\s--in-place\b)/),
  bashArg("ask", /^git( -C \S+)? (log|diff|show)\b.*\s--output/),
  bashArg("ask", /^git( -C \S+)? grep\b.*(\s-[a-zA-Z]*O|\s--open-files-in-pager)/),

  bashArg("ask", /(^|[|;&]\s*)rm\b/),
  bashArg("ask", /(^|[|;&]\s*)sudo\b/),
  bashArg("ask", /(\$\(|`)/),
  bashArg("ask", /(^|[|;&]\s*)(curl|wget|nc|ncat|socat|ssh|scp|sftp|rsync|telnet|ftp)\b/),
  bashArg("ask", /(>>?)\s*(?!(&|\/dev\/(null|tty)))\S/),
  bashArg("ask", /^date\b.*(\s-s|\s--set)/),
  bashArg("ask", /^file\b.*(\s-C\b|\s--compile\b)/),

  bashArg("allow", /^(grep|egrep|fgrep)\b/),
  bashArg("allow", /^find\b(?![\s\S]*\s(-delete|-exec\w*|-ok\w*|-fprint\w*|-fls\b))/),
  bashArg("allow", /^(ls|ll|dir|tree|exa|eza)\b/),
  bashArg("allow", /^(cat|head|tail|less|more|bat|nl)\b/),
  bashArg("allow", /^(sort|uniq|cut|tr|column|tac|rev)\b/),
  bashArg("allow", /^(basename|dirname|realpath|readlink|which|whereis|type)\b/),
  bashArg("allow", /^(file|stat|wc|du|df|pwd)\b/),
  bashArg("allow", /^cd([ \t]+[\w~./-]+)*[ \t]*$/),
  bashArg("allow", /^(whoami|id|uname|uptime)\b/),
  bashArg("allow", /^hostname(\s+(-[adfiIsA]|--all-fqdns|--long|--short|--domain|--fqdn|--ip-address|--all-ip-addresses))*\s*$/),
  bashArg("allow", /^date\b(?![\s\S]*\s(-s|--set))/),
  bashArg("allow", /^(diff|cmp|md5sum|sha1sum|sha256sum|sha512sum|shasum|b2sum|cksum)\b/),
  bashArg("allow", /^jq\b/),
  bashArg("allow", /^sed\b(?![\s\S]*\s(-i|--in-place)\b)/),
  bashArg("allow", /^awk\b/),
  bashArg("allow", /^yq\b(?![\s\S]*\s(-i|--inplace)\b)/),
  bashArg("allow", /^(echo|printf|true|false)\b/),
  bashArg("allow", /^(\[|test)(\s|$)/),
  bashArg("allow", /^(seq|comm|join|paste|fold|fmt|expand|unexpand)\b/),
  bashArg("allow", /^(od|hexdump|xxd|strings|base64|base32)\b/),
  bashArg("allow", /^(printenv|getent|locale|tty|groups|who|w|users|logname|cal)\b/),
  bashArg("allow", /^(nproc|arch|free|ps|lsof|ss|netstat)\b/),
  bashArg("allow", /^rg\b(?![\s\S]*\s--pre)/),
  bashArg("allow", /^(fd|fdfind)\b(?![\s\S]*(\s-[a-zA-Z]*[xX]|\s--exec))/),
  bashArg("allow", /^git( -C \S+)? (status|diff|log|show(?!-)|show-ref|blame|rev-parse|describe|shortlog|reflog|ls-files|grep|cat-file|ls-tree|rev-list|for-each-ref|merge-base|stash list|worktree list|submodule status)\b/),
  bashArg("allow", /^git( -C \S+)? branch(\s+(-a|-r|-v|-vv|-l|--list|--show-current|--no-color|--column(=\w+)?|--contains\s+\S+|--merged(\s+\S+)?|--no-merged(\s+\S+)?|--points-at\s+\S+))*\s*$/),
  bashArg("allow", /^git( -C \S+)? tag(\s+(-l|--list|-n\d*|--contains\s+\S+|--points-at\s+\S+))*\s*$/),
  bashArg("allow", /^git( -C \S+)? remote(\s+(-v|--verbose))?\s*$/),
  bashArg("allow", /^git( -C \S+)? remote (show|get-url)(\s+\S+)?\s*$/),
  bashArg("allow", /^git( -C \S+)? config\s+(--get|--get-all|--get-regexp|--list|-l)(\s+(?!--)\S+)*\s*$/),
  bashArg("allow", /^git( -C \S+)? config\s+[\w.-]+$/),
  bashArg("allow", /^kubectl (get|describe|logs|top|version|api-resources|api-versions|explain|auth can-i|config view|cluster-info|events)\b/),
  bashArg("allow", /^(docker|podman) (ps|images|inspect|logs|version|stats|info|history|diff|port|top|events|image (ls|inspect)|container (ls|inspect)|volume (ls|inspect)|network (ls|inspect)|system df)\b/),
];

const READONLY_BASH_GUARDS: GuardPolicy[] = [
  {
    regex: /\|\s*(?:sudo\s+)?(?:sh|bash|dash|ash|zsh|ksh|mksh)\b/,
    path: "command",
    policy: "deny",
  },
];

const DEFAULT_MODE_DEFINITIONS: Record<string, ModeDefinition> = {
  read: {
    default: "ask",
    tools: {
      read: { policy: "allow" },
      grep: { policy: "allow" },
      find: { policy: "allow" },
      ls: { policy: "allow" },
      tool_search: { policy: "allow" },
      bash: { policy: "ask", args: READONLY_BASH_ARGS, guards: READONLY_BASH_GUARDS },
      powershell: { policy: "ask" },
      codemode: { policy: "allow" },
    },
  },
  write: {
    base: "read",
    tools: {
      write: { policy: "allow" },
      edit: { policy: "allow" },
    },
  },
  full: {
    hidden: true,
    default: "allow",
  },
};

function defaultModeConfig(): { mode: string; modes: ModesConfig } {
  const built = buildModesConfig(DEFAULT_MODE_DEFINITIONS, "read", []);
  if (built === undefined) {
    throw new Error("built-in modes failed to resolve");
  }
  return built;
}

export const DEFAULT_CONFIG: PermissionsConfig = {
  ...defaultModeConfig(),
  groups: EMPTY_GROUPS,
};
