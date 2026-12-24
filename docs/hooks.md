# Agent hooks

Open **Settings → Plug-in → Hooks** (设置 → 插件 → 钩子). Hooks run in local main chats, scheduled turns and subagents. SSH sessions and side chats are outside their scope.

Choose **Global**, **General chats** (no project), or a specific local **Project**. Project rules follow the project ID. An optional working directory narrows any scope to one exact path. Use a rule’s switch to pause it. **Preview** checks matching, execution order, the command and its input. Supply sample stdout, stderr and an exit code to simulate a decision without running a program or granting access.

## Events and decisions

| Event                                        | Behavior                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `SessionStart`                               | Add context when a session starts, resumes, forks or restarts after compaction.        |
| `UserPromptSubmit`                           | Check a direct, scheduled or steering prompt before submission.                        |
| `PreToolUse`                                 | Block, ask, rewrite arguments or attach context to the result.                         |
| `PermissionRequest`                          | Review a pending operation before remembered grants or model review.                   |
| `PostToolUse`, `PostToolUseFailure`          | Supply model feedback or replace the model’s view of a tool result.                    |
| `SubagentStart`, `SubagentStop`              | Check a child’s prompt or request a follow-up on its answer.                           |
| `PreCompact`, `PostCompact`, `CompactFailed` | Block or defer compaction, add context after it, or observe a failure.                 |
| `Stop`                                       | Check the final answer and optionally request another reply.                           |
| `TurnFailed`, `TurnCancelled`                | Handle failure and cancellation separately.                                            |
| `SessionEnd`                                 | Best-effort cleanup on disposal, archive, clear, shutdown or 30 minutes of inactivity. |

Targets accept alternatives (`Bash|Edit`), wildcards (`*`, `?`) and restricted regular expressions. A condition narrows the match to a command, path or event input. Compound command matching can identify a subcommand for review. Command conditions run only when a parsed command matches; parser uncertainty alone does not trigger the rule. Treat patterns as filters, not a sandbox.

## Commands

Commands run as your OS user in the session directory. Review the program and its arguments first. Select **Executable** to pass literal arguments, or use Bash, PowerShell or the native shell. The child gets a filtered environment including `NISYRO_HOOK_EVENT`, `NISYRO_HOOK_ID`, `NISYRO_PROJECT_DIR`, `NISYRO_HOOKS_DIR` and `NISYRO_HOOKS_DATA`.

Read one JSON object from stdin. Native events include the session, project, turn and prompt identities, working directory, model and permission mode. Tool events include the tool name, input and call ID. Nested calls identify their parent. The `turn` field summarizes the current and preceding turns without copying previous prompts.

Exit 0 with empty stdout to do nothing. For example, to request review before a tool runs, return:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "ask",
    "permissionDecisionReason": "Review the destination before publishing."
  }
}
```

- `systemMessage` is a user notice. `additionalContext` goes to the model. A result replacement changes what the model sees while keeping the original top-level tool result in chat history.
- `updatedInput` replaces the complete argument object. The host checks the tool schema and permissions again. A later rewrite invalidates earlier approval suggestions. A permission request may restart execution once with changed arguments.
- `decision: "block"` with `reason`, or exit 2 with a reason on stderr, rejects a blockable operation. On `Stop` and `SubagentStop`, a block or `continuePrompt` asks for a follow-up. Check `stop_hook_active`; at most two extra replies are allowed. `PreCompact` can defer automatic compaction once. Explicit native blocks remain in force.
- Other failures follow the rule’s failure policy. Timeout is 1–120 seconds per command, including queue time. Up to eight commands run concurrently. Shutdown gives session-end hooks a short shared deadline.

## Configuration and trust

Settings rules and `hooks.json` files can coexist. Use the file editor for the user file in the app’s storage directory or `.nisyro/hooks.json` in a project. Each file can hold 128 commands and up to 256 KiB. For example:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "condition": "Bash(git push:*)",
            "command": "node",
            "args": ["${NISYRO_HOOKS_DIR}/review.js"],
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

User file commands run when enabled. Project commands require local trust for each effective definition. Review the script itself: trusting a command does not pin the contents of files it runs. File rules refresh at turn boundaries. Disabling a rule or revoking trust in Settings also removes it from active sessions. Tool and approval checks run in order. Independent file handlers may run in parallel; their decisions merge in declaration order.

Review a file draft before saving. Independent edits can merge; overlapping edits show their location. The app retains up to 12 local versions per file, including command arguments. Restore a version as a draft and check it before saving. Trust and permission grants are not backed up with the file. You can clear versions separately from run history.

Open [**Hook configuration**](screenshots/zh-CN/hook-configuration.png) beside the search field to review rules in the selected scope. A global or individual project view includes commands from its file. Use **More → Edit source file** for JSON and version history.

**Export** starts in the scope selected in the list. Choose Nisyro rules to keep actions and conditions, or commands only for a scope-free `hooks.json`. Global and individual project exports include file commands resolved for this platform. All projects and all scopes copy only in-app rules. The preview shows the count and any skipped rules.

**Import** moves all pasted rules to the selected scope before checking for duplicates. Pick a specific project to import into it. Choose **Keep original scopes** to restore a Nisyro backup across scopes. Imported rules start disabled with fresh IDs. Select `claude` or `codex` for compatible command input and output. These adapters translate supported tool names, arguments, responses and transcript formats. They do not load plugins, run asynchronous handlers or send terminal escape sequences.

## Permissions and diagnostics

Automatic approval requires an explicit opt-in for the command rule and an eligible host request. Sensitive operations, deletion, remote commands and sandbox escalation retain host review. Permission updates can target the session, local directory, project or user settings. Review or revoke records on the authoring rule. A denial takes precedence over a request for review, which takes precedence over approval.

**Recent Runs** keeps up to 512 entries or 1 MiB. It shows matching, timing, exit status, input and output sizes, rewrites and permission outcomes. Notices and reasons can appear in history; avoid including secrets. Use `suppressOutput` to omit the message from the run record.

Large result fields may be shortened on stdin. Native `input_omissions` identifies shortened fields. Approval requests and tool arguments are never shortened for authorization. Long context may be saved as a read-only session file. Compatible transcripts are stored separately. Files share an 8 MiB session quota and a 64 MiB total quota. Session cleanup removes temporary output; later writes reclaim abandoned directories after 24 hours or under quota pressure.
