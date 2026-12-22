# Agent hooks

Open **Settings → Plug-in → Hooks** (设置 → 插件 → 钩子). Rules run in list order in local main chats, scheduled turns and subagents. They do not run on SSH hosts or inside side chats. New rules run as soon as you save them. Select a rule’s name to edit it. Use its switch to pause or resume it, and **More** to reorder or delete it. Resuming a command opens it for review before it runs. Open **Recent Runs** to check results.

Choose **Global** for all local sessions, **General chats** for sessions without a project, or **Project** to select one local project. The list shows rules defined in the selected scope. Search within it or add a rule to inherit the selection. You can change the scope in the editor. Project rules follow the project ID, even after a rename. The optional working directory in **Advanced settings** further restricts the scope to an exact path (not recursive).

For example, choose **Before tool use**, **Ask for Approval**, target `command` and input pattern `git push*`. Enter a reason, preview a sample command and save. This adds a confirmation even if the normal policy would allow the command. Input patterns are convenience filters, not a shell parser or security boundary.

## Matching and actions

Targets accept case-insensitive alternatives separated by `|`. Both target and input patterns match the whole string; `*` spans any number of characters. Empty patterns match anything. With no specific target the event name is used. Tool input matches `command`, `path`, `file_path` or the JSON arguments. A block stops subsequent rules for that event.

| Event                                        | Target                                       | Available in addition to commands and notifications           |
| -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------- |
| `SessionStart`                               | `startup` or `resume`, once per live session | Context                                                       |
| `UserPromptSubmit`                           | `direct`, `steer` or `schedule`              | Block or add context                                          |
| `PreToolUse`                                 | Tool name                                    | Block, request confirmation or add context to the result      |
| `PermissionRequest`                          | Command tool, file action or approval title  | Deny a reviewed operation before grant lookup or model review |
| `PostToolUse`, `PostToolUseFailure`          | Tool name                                    | Add context to the result                                     |
| `SubagentStart`, `SubagentStop`              | `subagent`, `SubagentStop`                   | Block or add context at start                                 |
| `PreCompact`, `PostCompact`, `CompactFailed` | `manual`, `threshold` or `overflow`          | Cancel before compaction or queue context after it            |
| `Stop`                                       | `Stop`                                       | Runs on a normal final answer                                 |
| `TurnFailed`, `TurnCancelled`                | `failed`, `stopped`                          | Separate failure and cancellation handling                    |
| `SessionEnd`                                 | `close`                                      | Best effort on disposal or shutdown                           |

## Commands

Commands run with your OS permissions in the session directory. Use absolute paths to trusted programs. The default shell is PowerShell on Windows and `/bin/sh` elsewhere. Select **Executable** for a program and literal arguments, one per line. The child receives a limited environment plus `NISYRO_HOOK_EVENT` and `NISYRO_HOOK_ID`. Event data is sent as one JSON object on stdin, not interpolated into commands.

Common input fields: `hook_event_name`, `session_id`, `parent_session_id`, `turn_id`, `cwd`, `project_id`, `transcript_path`, `model`, `permission_mode`. Event-specific fields include `source`, `prompt`, `tool_name`, `tool_input`, `tool_use_id`, `tool_response` (text blocks), `trigger`, `summary`, `last_assistant_message`, `stop_hook_active`, `status` and `error`.

Exit 0 with empty stdout for no action or write a JSON object. For example, a `PreToolUse` handler can return:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "ask",
    "permissionDecisionReason": "Review the destination before publishing."
  }
}
```

- `systemMessage` is a desktop notice, separate from model context. `additionalContext` adds model input on supported events. Plain text becomes context on session start, submission or subagent start; elsewhere it becomes a notice.
- `decision: "block"` with `reason`, `permissionDecision: "deny"` or exit 2 with a reason on stderr blocks a blockable event. An allow verdict never overrides normal permissions. `updatedInput` replaces the complete argument object before validation and permission checks. `updatedResult` replaces successful tool output.
- `continuePrompt` or a blocking verdict on `Stop` or `SubagentStop` asks the model to continue. At most two extra replies are requested. Check `stop_hook_active` to avoid repeating a request.
- Other nonzero exits, invalid JSON and timeouts follow the rule’s failure policy. Timeouts are 1–120 seconds. The most recent 80 runs retain status, timing, session ID, rule name and notice or diagnostic. Avoid including sensitive data in notices.

## Moving rules

Use **Import & Export** to copy the current JSON or paste rules. Import appends disabled copies with fresh IDs. Review the command, arguments and working directory before enabling. The limit is 128 rules. Grouped command documents are also accepted:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "bash",
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": ["/absolute/path/check.cjs"],
            "condition": "Bash(git *)",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

This imports command definitions, not plugin installations, arbitrary regular expressions or vendor permission changes. Resolve plugin-specific paths and variables yourself. No workspace configuration is executed automatically.
