<p align="center">
  <img src="docs/assets/wordmark.png" alt="Nisyro" width="560" style="position: relative; left: 7px;">
</p>

<h1 align="center">Nisyro Harness</h1>
<p align="center">
  A local-first desktop agent for editing files, reviewing code, and scheduling tasks alongside your chats.
</p>
<p align="center">
  <a href="https://github.com/Inexplicable-YL/nisyro/releases"><img src="docs/assets/download.svg" alt="Download Nisyro for Windows or macOS"></a>
  <a href="https://github.com/earendil-works/pi"><img src="docs/assets/pi.svg" alt="Powered by Pi"></a>
  <a href="LICENSE"><img src="docs/assets/license.svg" alt="GPL-3.0-or-later"></a>
</p>
<p align="center">
  <strong>English</strong> · <a href="docs/i18n/README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#chat-commands">Chat commands</a> ·
  <a href="#data-and-permissions">Data and permissions</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

![Atlas Docs workspace showing Shanghai walking routes, a chat about missing dependencies, and the original README side by side](docs/screenshots/en-US/workspace.png)

_Example: a teammate follows the README and the first command fails. Compare the agent’s diagnosis with the original instructions. All screenshots use sample data._

## Get started

Choose a package from [GitHub Releases](https://github.com/Inexplicable-YL/nisyro/releases). If no package is available, [run from source](#build-from-source). Read the [terms of use](docs/terms.md) and [privacy terms](docs/privacy.md) before installation. Both are in Chinese.

| Desktop                | Package                     |
| ---------------------- | --------------------------- |
| Windows x64            | `.exe` installer (unsigned) |
| macOS on Apple Silicon | `.dmg` or `.zip` (preview)  |

The first release uses its own data and workspace directories. It does not import data from Dela or earlier versions. Install updates manually from GitHub Releases. There is no desktop build for Intel Macs or Linux.

### Connect a model

You need a model provider to chat with the agent. You do not need a Nisyro account. If you skip this step during setup, open Settings → Model services later.

The interface is available in Simplified Chinese and English. Choose the language under Settings → General → Application. The change applies immediately, including native menus, dialogs, and notifications.

- **Listed provider:** Enter your API key, choose a model, and select Save and finish.
- **Custom endpoint:** Select Custom, then enter a name, protocol, API URL, and key. Select Test connection. Select Import models and choose one to save.

Custom endpoints can use OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or the Gemini API.

### Try a project

1. Choose New project → Import existing folder and open a familiar repository. For a single document, you can also select New chat and attach the file.
2. Type `@` in the project chat and pick a file from the list. The example below uses a frontend project with pnpm. Substitute your own dependency manifest and build scripts.
3. Select Plan mode from the permissions menu. Send this request and read the analysis before approving a plan.

> Compare @README.md with @package.json. Where would someone following the setup instructions on a fresh checkout get stuck? List any missing steps, the evidence for each, and a proposed fix. Don’t edit anything yet.

In the sample project, the `dev` script calls Vite, but the README skips installing dependencies. Select Split right, then open `README.md` from the file tree to compare the two as shown above.

**Approving a plan switches the session to Auto-approve.** To confirm edits individually, switch to Ask for approval before sending the next request:

> Edit only the local development section of the README. Add the dependency installation step, keep the original startup command, and tell me how to verify the instructions in a fresh directory.

## Capabilities

| What you want to do                                                | Where to start                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Inspect files, run commands, and check a change                    | [Project workspace and Git review](#project-workspace-and-git-review)           |
| Ask a side question, compare approaches, or pick up an old thread  | [Conversations and context](#conversations-and-context)                         |
| Collect notes, find attachments, or discuss a chart in a PDF       | [Documents and library](#documents-and-library)                                 |
| Work toward a testable result or investigate independent questions | [Goals, background tasks, and subagents](#goals-background-tasks-and-subagents) |
| Check links every morning or draft release notes on Fridays        | [Scheduled tasks](#scheduled-tasks)                                             |
| Edit server files and preview a remote development server locally  | [Remote projects over SSH](#remote-projects-over-ssh)                           |
| Reuse instructions, look up sources, or connect other apps         | [Skills, web access, and connectors](#skills-web-access-and-connectors)         |
| Share a landing page or a frontend build                           | [Publish a static site](#publish-a-static-site)                                 |

### Project workspace and Git review

Open code, Markdown, or images from Files. Split the view to compare two files or keep the conversation beside the editor. In the Files header, select Open project terminal to run builds and tests, or Open project to choose an external editor or file manager.

Click a file in the agent’s change summary to see what changed during that turn. In a Git project, Changes shows the working tree, including uncommitted edits you or another tool made outside the chat.

![README diff in the Git working tree. The added line on the right runs pnpm install --frozen-lockfile before pnpm dev](docs/screenshots/en-US/review.png)

In this example, only the local development section changed. For a second opinion, ask for a **read-only review**:

- **Review local changes.** `/review` checks staged, unstaged, and untracked files. If the working tree is clean, it compares the current branch with the default branch.
- **Review another branch.** `/review feature/login main` reviews commits on `feature/login` relative to `main` without checking it out. Replace the branch names with your own.
- **Trace a change.** Filter the commit graph to the current branch or show all branches. Open a commit to see its file changes. You can also fetch, pull, push, or publish a branch.

### Conversations and context

**Pick up a long task.** Ask the agent to compare two test runs or find the instruction you gave earlier. It can look up saved output and read relevant passages after compaction. It also reuses matching file ranges and repeated output to keep more room for new work.

**Ask a side question.** Try `/btw Why use --frozen-lockfile here?` Side chat carries over the current context. Close it to discard the detour, or select Keep as new chat to keep it as a separate conversation.

**Explore a different approach.** `/fork` creates a conversation from the latest reply. Try a minimal fix in one conversation and outline a complete onboarding guide in the other. Both chats still operate on the same project files. Use separate working directories if the edits need to stay independent.

**Continue a long investigation.** Expand earlier messages or tool activity to see how the agent reached a conclusion. Try `/compact Keep verified commands, failure causes, and open questions` to summarize the thread. After compaction, ask the agent to find an earlier file edit, check a saved tool result, or search a background task log for an error. While the agent works, queue a follow-up or use Insert to change direction in the current turn.

**Change direction.** If your inserted message is still pending after one second, the agent interrupts the current reply, foreground command, program, subagent, or wait for a task. Background tasks keep running. Changes already made stay in place. You can ask the agent to check recent model requests and tool calls if a task stalls.

#### Chat commands

Type `/` to see what’s available in the current chat. Reviews need a Git repository. Side questions and forks need an existing conversation.

| Example                                          | What it does                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `/new`                                           | Start a fresh chat in the current project.                                          |
| `/name Setup guide`                              | Give the chat a searchable title.                                                   |
| `/btw What does this flag do?`                   | Ask a question on the side.                                                         |
| `/fork`                                          | Branch the conversation without creating a Git branch.                              |
| `/plan Trace the startup sequence` · `/plan off` | Enter or leave Plan mode.                                                           |
| `/review` · `/review feature/login main`         | Review working tree or branch changes.                                              |
| `/goal Fix the failing tests and rerun them`     | Work toward a result across turns.                                                  |
| `/compact Keep the reproduction steps`           | Summarize the conversation with a specific focus.                                   |
| `/autocompact` · `/autocompact auto`             | Inspect the current model’s automatic compaction window or reset it to the default. |
| `/connector`                                     | Open the connector manager.                                                         |

### Documents and library

- **Write and revise.** Select Save as note on a reply and keep editing it in Markdown. Switch to source mode, insert local images, or edit tables and checklists.
- **Discuss one chart.** Select a region in a PDF preview and send the cropped image with a question: “Does the total in this chart agree with the last row of the table? Show the arithmetic.” Choose a model that accepts images.
- **Preview or parse.** On Windows with Microsoft PowerPoint installed, export a `.pptx` to PDF for preview. If you ask the agent to extract content from a PDF or Office document with MinerU, first check that you can share the original with that service.
- **Find earlier work.** Filter the Library by source to find notes, uploads, and files generated in chats. Global search finds projects, chats, and settings. Revisit archived conversations under Settings → Archived conversations.
- **Hand off a conversation.** Export the current branch as a ZIP. Check the text and attachments for private logs, screenshots, and internal links before sharing.

### Goals, background tasks, and subagents

The Tasks bar above the composer shows progress and the current step. Expand it to see each step’s status. The in-progress count includes pending steps. The processed count includes completed and cancelled steps. Once all steps are done or cancelled, the summary shows only the number completed in both views. Cancelled steps don’t count toward progress or completion. Ask the agent to revise or clear the list. An unfinished list stays available when you reopen the chat or compact its history.

| Need                                          | Use                | Example                                                                                                         |
| --------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Reach a verifiable outcome                    | Goal               | `/goal Fix broken links, rerun the checker, and list any remaining failures`                                    |
| Wait for a slow command                       | Background command | “Run the full test suite in the background. Group failures by cause when it finishes.”                          |
| Investigate independent questions in parallel | Subagents          | “Have separate subagents check Windows and macOS setup instructions. Report differences without editing files.” |
| Start at a specific time                      | Automation         | “Summarize merged changes every Friday at 4 PM.”                                                                |

Goals can make repeated model calls and consume your provider quota. Use `/goal pause`, `/goal resume`, `/goal edit`, or `/goal clear` to control a goal. Resume it manually after restarting the app.

For example, `/goal --tokens 80000 --requests 20 --seconds 900 --verify Fix the failing tests` sets three optional limits and requests a separate read-only review before completion. The goal shares its budget with subagents and the reviewer. Review uses the current model and costs additional requests. Without `--verify`, the usual completion checks still apply.

The goal bar shows usage for these options. Token totals include cached tokens and use estimates when the provider omits usage. In-flight requests can take the total past the token limit. Time spent paused or waiting for your answer does not count. Resume adds another allowance only for exhausted limits.

The agent picks a subagent type for each task. A worker can edit files and run commands. An explore subagent researches files, past chats and the web, and a verifier checks finished work. Explore and verifier subagents are read-only: they cannot write files, run tests or builds, use connectors or delegate further. Every subagent follows the permission mode of its chat, and its approval requests appear there. A subagent keeps its type when resumed.

You can ask the agent to pass new instructions to a running subagent or resume a finished one. Specify a configured model and reasoning effort when delegating. New subagents inherit the parent settings by default, and resumed subagents retain their own settings.

Switching chats leaves running tasks in progress. Return to the original chat for progress, logs, and results. Under Settings → General, enable desktop notifications for completed or failed tasks, approvals, and questions that need your input.

### Scheduled tasks

Open Schedules → New task. Here’s how to set up a weekday documentation check:

1. Enter a prompt: “Check Markdown files changed in the past day. List broken relative links with file names and line numbers. Report only.”
2. Choose a project and destination. Start a new chat for each run to keep reports separate, reuse a thread to compare reports over time, or select an existing conversation.
3. Set the time zone, start time, and recurrence. Run once, every few minutes or hours, daily, on weekdays, weekly, monthly, or on a custom schedule.
4. Check the permissions and run it manually once. Review delivery history, pause or edit tasks in the list, and look for overlapping runs on the calendar.

![Scheduled task calendar with weekday link checks, daily route checks, and weekly and monthly tasks](docs/screenshots/en-US/calendar.png)

The scheduler runs locally. **Keep the app running and the computer awake at the scheduled time.** When plugged in, you can enable Stay awake under General. Successful delivery means the request reached the chat. A tool that needs approval will still wait for you.

**Run a rule when an event occurs.** In [Settings → Plug-in → Hooks](docs/hooks.md), choose all local sessions, general chats, or one project. For example, you can require approval before the agent runs `git push` in a specific project. Preview a match without running a command, inspect recent decisions and revoke approvals. Project commands require local trust. Imported rules start disabled. Review commands before enabling them: they run with your operating system permissions.

### Remote projects over SSH

Run the desktop app on Windows or macOS and work on a Linux x64 or arm64 host.

1. Confirm that you can log in with SSH. Pick a host from `~/.ssh/config` in New remote project, or enter the destination and optional port under Settings → Remote connection. Choose default SSH authentication, a private key file, or a password. Remembered passwords are encrypted on this device. Otherwise, enter the password again after restarting Nisyro.
2. Connect and select the remote project directory. Nisyro installs a helper on the host. SSH reads your credentials. File operations and commands run on the host, while chat history stays on your desktop.
3. Start a development server on the host. Choose Open beside a listening port to create an SSH tunnel and visit the service in your local browser. Stop forwarding to close the tunnel.

### Skills, web access, and connectors

| Task                                   | Setup                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repeat a team workflow                 | Import a Skill under Settings → Skills, then select it in chat. Changes to global and local project Skills appear on the next turn.                                      |
| Find sources or read a known URL       | Configure a search service and select web search in the composer. `web_search` finds sources by keyword. `web_fetch` reads a specific URL.                               |
| Use Model Context Protocol (MCP) tools | In Connector → Add custom connector, choose a local command, Streamable HTTP, or legacy SSE. Remote servers support bearer tokens and OAuth. Calls reconnect on demand.  |
| Access third-party apps                | Enable Composio or Pipedream under Connector, configure your service account, and authorize individual apps. Check authorization records from the chat’s connector menu. |

**Programmatic tool calling (PTC)** helps when a task produces more data than the model needs. For example, ask the agent to read several test reports, deduplicate errors, and return only failing tests and their files. With PTC enabled, the agent can combine tools in `run_code` and return the filtered results to the model. Each call follows the session permissions. A change to this setting takes effect in a new session or after the next successful compaction.

If a model request fails or takes longer than expected, ask the agent to check recent requests with `recall_output` and `context: "attempts"`. The report groups retries and shows timing and model-reported usage for each attempt.

### Publish a static site

Start from a personal homepage, event invitation, or product page under Website. Selecting an example opens a draft request for you to edit and send. If you already have a frontend build, specify the output directory:

> Check the static pages and asset references in dist. Publish only that directory. First show me the file count, size, target platform, and whether this would replace an existing site.

![Five published example sites with thumbnails, URLs, hosting providers, deployment times, and Share and Manage buttons](docs/screenshots/en-US/sites.png)

1. Add your Cloudflare, Netlify, Vercel, or EdgeOne credentials under Settings → Website publishing. EdgeOne China and international accounts use separate tokens.
2. Choose a static directory with an `index.html` at its root. Review the platform, file count, size, potential secrets, and any replacement before confirming. **Your hosting provider serves the uploaded files publicly.** Server-side rendering and serverless functions are unsupported.
3. Copy the link from the site card in chat. Under Website, update the files, bind a custom domain, or check its status. Cloudflare, Netlify, and Vercel let you unpublish and restore a site. EdgeOne only offers deletion. See the [platform guide](docs/deploy.md) for setup and limits.

## Data and permissions

Use [settings files and environment variables](docs/settings.md) to configure session defaults, local projects and separate profiles.

Nisyro stores chats, library items, and settings on your device without cloud sync. **Local storage does not mean offline inference.** Your model provider receives conversation context, including file contents and tool results the agent uses. Search services receive queries, and connectors send tool arguments to their services. **MinerU receives the original PDF or Office file when you request parsing.** Previewing a document in the app is a separate action.

| Session mode     | What to expect                                                                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan mode        | Investigate and propose a plan. Approving the plan switches to Auto-approve.                                                                                                            |
| Ask for approval | Routine inspection commands and saved grants run directly. Review other commands, web and connector requests, and changes on a card.                                                    |
| Auto-approve     | Local rules handle routine reads and workspace edits. The current model checks other eligible commands and connector calls. Sensitive actions and inconclusive checks come back to you. |
| Full access      | Confirm before enabling. Commands run with your local or SSH account permissions. Destructive operations against filesystem roots remain blocked.                                       |

Use **Always allow** on eligible cards to remember a choice for the session or project. Session grants expire when the app exits. Review or revoke grants in the permissions menu. A request to widen the sandbox applies to one run only.

Automatic checks may send your latest request and the proposed action to your selected model provider and consume tokens. The checker receives no tools, attachments or tool history.

Restricted modes limit writes but do not isolate all reads or network access. Protect backups of the application data directory: it contains chat history, attachments, and service settings. Search API keys and custom headers reside in the local database. Error logs and crash reports stay on this device. Nisyro backs up damaged chat files locally before repairing them. See the [privacy terms](docs/privacy.md) for service-specific data flows and the [security policy](SECURITY.md) for private reports.

## Build from source

Use Node.js [24.22.1](.node-version), [pnpm 12.10.0](package.json), and Go 1.25.2 or later. On Windows, install Git for Windows for the agent’s Bash commands.

```sh
git clone https://github.com/Inexplicable-YL/nisyro.git
cd nisyro
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm check` for the project checks, then `pnpm smoke` to test the built desktop app. On a supported desktop, `pnpm package:dist` builds a local installer without publishing it.

## Project links

[Report a bug](https://github.com/Inexplicable-YL/nisyro/issues) · [Discussions](https://github.com/Inexplicable-YL/nisyro/discussions) · [Third-party notices](THIRD_PARTY_NOTICES.md)

The following guides are in Chinese:

- [Contributing](CONTRIBUTING.md) · [Development](docs/DEVELOPMENT.md) · [Architecture decisions](docs/adr/README.md)
- [Project scope](docs/what-we-not-do.md) · [Changelog](CHANGELOG.md) · [Release guide](docs/RELEASE.md)

## License and credits

Nisyro is based on [Dela](https://github.com/Chang-Yo/Dela) and started as a separate project on November 20, 2026. The project code is under [GPL-3.0-or-later](LICENSE). Third-party code and assets retain their original rights and licenses.

Thanks to the authors and contributors of Dela and Nisyro. [FRAMENEO](https://www.frameneo.com/) provided package distribution for the upstream project.
