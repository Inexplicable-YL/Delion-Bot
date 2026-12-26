# Settings files and environment variables

Create `settings.json` in the application data directory. The default location is `%APPDATA%\nisyro\settings.json` on Windows and `~/Library/Application Support/nisyro/settings.json` on macOS. Alternatively, set `NISYRO_CONFIG_FILE` to an absolute JSON path before launching the app. Keep this file outside projects. Save it as UTF-8 JSON, up to 256 KiB. Version 1 is the default.

The runtime reads session settings again when it needs them. Restart the app after changing desktop settings or its launch environment.

## File locations and precedence

Each valid field overrides earlier sources in this table. Removing a field restores the next applicable value. Saving an unrelated setting in the app never copies a file or environment override into the database.

| Priority, low to high | Source            | Location                                                                                             |
| --------------------- | ----------------- | ---------------------------------------------------------------------------------------------------- |
| 1                     | Built-in defaults | [Session preferences](../src/core/protocol/session-preferences.ts)                                   |
| 2                     | Settings controls | Current profile database                                                                             |
| 3                     | User file         | `settings.json` in the application data directory, or the absolute JSON path in `NISYRO_CONFIG_FILE` |
| 4                     | Project file      | `.nisyro/settings.json` under a local project root                                                   |
| 5                     | Local file        | `.nisyro/settings.local.json` under the same root                                                    |
| 6                     | Environment       | Variables inherited by the desktop app                                                               |

A malformed document or unsupported version is ignored. Valid fields in a user file still work when a sibling is invalid. Project files require explicit approval and must pass validation. General chats and SSH projects use the global sources.

## Approve a local project file

Review the file before enabling it. A project can change the model, shell and review instructions. Copy its SHA-256 digest into `trustedProjects` in your **user** file, keyed by the absolute project root. Use `project` for the shared file and `local` for the personal file. Include only the files you reviewed. Replace the sample digest with the hash of the exact bytes on disk.

```json
{
  "trustedProjects": {
    "D:/work/example": {
      "project": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  }
}
```

From the project root, use `Get-FileHash -Algorithm SHA256 .nisyro/settings.json` in PowerShell or `shasum -a 256 .nisyro/settings.json` on macOS. Changing any byte, including line endings, invalidates approval. Review the new version before updating its digest. Remove an entry to revoke it. Ignore `.nisyro/settings.local.json` in Git before adding personal overrides. Nisyro leaves your project's ignore rules alone.

## Check configuration from source

With dependencies installed, run `pnpm exec jiti scripts/tools/inspect-settings.ts` in the source checkout. Append an absolute project path to check both project files. Run it under the same environment as the desktop app. The report shows paths, file digests, activation, invalid fields and the source of each session default and global timeout. It also lists configured desktop overrides. It omits values and opens an existing settings database read-only. Invalid settings return a nonzero status. A valid but unapproved project file is marked inactive.

## Session defaults

A shared project file can contain the following settings.

```json
{
  "version": 1,
  "session": {
    "reviewMode": "inline",
    "reviewRules": "Check migrations for backward compatibility.",
    "subagentLimit": 3,
    "autoCompact": true,
    "keepRecentTokens": 16000,
    "retries": 2
  }
}
```

Use the same field names in the user file. Environment names start with `NISYRO_SESSION_` and use uppercase words separated by underscores. For example, `NISYRO_SESSION_KEEP_RECENT_TOKENS=24000` overrides the example above. Use decimal integers, `true` or `false` (also `1` or `0`), literal text for strings and JSON for the model choice.

| Field                                                                             | Accepted values                                                            |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `defaultModel`                                                                    | `null` or an object with `providerId` and `model` from an enabled provider |
| `shell`                                                                           | `auto`, `cmd`, `powershell`, `bash`, `sh` subject to platform availability |
| `permission`                                                                      | `plan`, `approval`, `auto-approval`, user scope only                       |
| `nativeDelete`                                                                    | Boolean, user scope only                                                   |
| `questionPolicy`, `goalQuestionPolicy`, `planQuestionPolicy`                      | `auto`, `block`, `skip`                                                    |
| `generateTitle`, `stopSubagents`, `stopCommands`, `notifyProgress`, `autoCompact` | Boolean                                                                    |
| `goalRounds`, `backgroundLimit`, `subagentLimit`                                  | 1–256 rounds, 1–10 background jobs, 1–16 subagents                         |
| `backgroundTimeout`, `outputRateLimit`, `outputLimit`                             | 1–1440 minutes, 1–64 MiB/s, 1–1024 MiB                                     |
| `retries`, `retryDelay`, `retryAfterLimit`                                        | 0–10 retries, 1–60 seconds, 1–600 seconds                                  |
| `keepRecentTokens`                                                                | 1000–100000                                                                |
| `reviewMode`, `reviewRules`                                                       | `inline` or `subagent`, up to 2000 characters of instructions              |

The shell and initial permissions apply when creating a session. A saved session model takes precedence over the default. Retry and compaction settings apply on the next turn. A running command keeps the environment and limits it started with.

## User file options

```json
{
  "version": 1,
  "session": { "permission": "approval", "generateTitle": false },
  "timeouts": { "firstEventMs": 180000, "idleMs": 600000, "requestMs": 900000 },
  "modelTimeouts": { "my-model": { "requestMs": 1200000 } },
  "reminders": { "providers": { "skill-catalog": { "enabled": false } } },
  "environment": { "LANG": "en_US.UTF-8", "OLD_FLAG": null }
}
```

- Timeout values are positive integer milliseconds up to 2147483647. Model service settings take priority, followed by `NISYRO_LLM_MODEL_TIMEOUTS` (JSON by model ID), `modelTimeouts`, global environment variables, `timeouts` and built-in defaults. A shorter caller deadline still applies. The global variables are `NISYRO_LLM_FIRST_EVENT_TIMEOUT_MS`, `NISYRO_LLM_STREAM_IDLE_TIMEOUT_MS` and `NISYRO_LLM_REQUEST_TIMEOUT_MS`.
- `NISYRO_SYSTEM_REMINDERS` accepts a JSON object matching the [reminder settings](../src/core/agent/context/system-reminder/policy.ts). It replaces the user file's reminder section when opening a session.
- `environment` sets literal strings or removes inherited names with `null` for new local terminals and full-access local agent commands. Sandboxed commands, hooks, MCP and remote shells keep separate environment rules. Names for secrets, app state, shell startup, paths and loaders are restricted. The app filters internal variables and common credential names before launching local commands, terminals and MCP servers. Name filtering cannot identify every secret. Keep secrets out of these files.
- To reference a model key, launch the app with an environment variable such as `NISYRO_KEY_WORK` and enter `env:NISYRO_KEY_WORK` in the provider's **API Key** field. Only the reference is saved. If the variable is missing or empty, the provider has no usable key. The app does not load project `.env` files.

## Desktop settings

Set `application` in the user file to override the profile's desktop preferences at startup. Restart after adding, changing or removing these overrides. The inspection script reports what the next launch will read. Fields you omit retain their previous settings. An object such as `appearance` replaces that entire group, using its built-in defaults for omitted members.

```json
{
  "application": {
    "locale": "en-US",
    "theme": "system",
    "zoom": 1,
    "fontSize": 16,
    "desktop": { "tray": true, "keepAwake": false, "notifications": true },
    "appearance": { "codeSize": 14, "contrast": "strong" }
  }
}
```

The other supported fields are `taskNotifications`, `wallpaperMode`, `keybindings` and `autoClean`. See the [desktop settings contract](../src/modules/settings/contract.ts) for allowed values. Use `NISYRO_APP_` followed by the field name in uppercase with underscores to override the file, for example `NISYRO_APP_FONT_SIZE=18`. Use literal strings for locale, theme and wallpaper mode. Use JSON for numbers, booleans and objects.

## Separate profiles

Set `NISYRO_PROFILE` to a name such as `work` before launching the app. Use 1–48 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The app adds `-work` to its default application data and working directory names. Set `NISYRO_DATA_DIR` to an absolute directory to put both under one root, for example `profile-work` and `storage-work`. Without a name these directories are `profile` and `storage`. A working directory selected in Settings takes priority within that profile. Switching profiles leaves existing files in place. An explicit `NISYRO_CONFIG_FILE` can share one configuration across profiles.
