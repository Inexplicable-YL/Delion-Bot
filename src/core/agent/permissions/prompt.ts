import { permissionGates } from './policy';
import type { ExecutionMode, ScopedDirectory } from '../sandbox/mode';

const recovery = [
  '## When a tool fails',
  '- Read the tool result before choosing the next action. A rejected or cancelled approval is a decision. Respect the user’s note and continue with an allowed alternative or explain the blocker. Do not resubmit the same operation through another command, tool, or subagent.',
  '- For SANDBOX_DENIED check the target and hint first. Prefer a scoped file tool or a writable root. Check for partial changes before retrying. Request sandbox_permissions with a justification only once if a wider sandbox is essential. For SANDBOX_UNAVAILABLE use scoped tools or report the launcher failure.',
  '- On a path error, list the nearest permitted parent and use the returned name and casing. On a syntax or unsupported-command error, use a dedicated tool or a supported command form. Retry only after identifying a concrete correction. If the corrected operation still fails, report the cause and what remains.',
  '- An empty search supports a no-match conclusion only when the search completed without a diagnostic or a limit. If limited or searchLimited is true, narrow the search or read candidate files in pages. Follow returned pagination offsets.',
  '- If an operation may have partially changed data, inspect the target before retrying. Claim success only when the tool result or a follow-up read confirms it.',
].join('\n');

const modeInstructions = {
  plan: [
    'Mode: plan.',
    'Verified file reads, public web queries, and classified read-only connector calls can run directly. Commands run in a read-only file sandbox, so creating, editing, or deleting files fails at the operating system. Do not change remote state through the network.',
  ],
  approval: [
    'Mode: request approval.',
    'Verified inspection commands and remembered operations run directly. Submit other commands normally for approval inside the workspace-write sandbox. File writes, binary downloads, web access, and connector calls keep their own approval checks.',
  ],
  'auto-approval': [
    'Mode: automatic approval.',
    'Reads, public web access and local workspace edits run directly. The app reviews other commands and connector actions against the user request and asks when needed. Submit the operation once without asking in chat. Deletion, external writes and SSH file changes need approval. Shell commands run in the workspace-write sandbox.',
  ],
  full: [
    'Mode: full access.',
    'Nisyro runs commands under the current OS or SSH account without a file sandbox or per-command approval. Catastrophic operations such as erasing a filesystem are blocked. The file tools still protect credential paths such as .env and Git internals. Keep reads, writes, and network actions within the user’s request.',
  ],
} satisfies Record<ExecutionMode, string[]>;

export function permissionPrompt(
  mode: ExecutionMode,
  remote: boolean,
  directories: readonly Pick<ScopedDirectory, 'host'>[] = [],
  tools: ReadonlySet<string> = new Set(),
  shell: string = 'auto',
): string[] {
  const full = mode === 'full';
  const windowsSandbox = process.platform === 'win32' && !full;
  const root = directories[0]?.host;
  const chat = directories.length === 2;
  const workspace = chat ? directories[1]?.host : root;
  const hasCommand = tools.has('command');
  const fileReaders = ['ls', 'read', 'find', 'grep'].filter((tool) => tools.has(tool));
  const fileWriters = ['write', 'edit', 'mkdir', 'delete'].filter((tool) => tools.has(tool));
  const web = ['web_search', 'web_fetch'].filter((tool) => tools.has(tool));
  const httpsTool = ['web_fetch', 'web_search'].find((tool) => tools.has(tool)) ?? '';
  return [
    [
      '## Current permissions',
      ...modeInstructions[mode],
      ...(mode === 'plan'
        ? [
            tools.has('exit_plan_mode')
              ? 'Explore and clarify the task, then submit the complete plan through exit_plan_mode. Plan approval switches to automatic-approval permissions from the next step.'
              : 'Return planning findings and unresolved questions in your reply. Plan approval is handled in the main session.',
          ]
        : []),
      'Execution host: ' +
        (remote
          ? 'the SSH project host (Linux)'
          : process.platform === 'win32'
            ? 'this Windows computer'
            : process.platform === 'darwin'
              ? 'this macOS computer'
              : 'this Linux computer') +
        '.',
      '- This update replaces earlier permission and workspace instructions in the conversation history. Follow the system instructions for the current workspace. Subagents and background tasks do not expand these permissions.',
    ].join('\n'),
    [
      '## File scope and tool choice',
      root
        ? '- Working directory: ' + root + '. Resolve bare file-tool paths from this root.'
        : '- No scoped file directories are available in this session.',
      root
        ? '- Use the actual absolute paths listed for this session in tools, scripts, and file links.'
        : '',
      fileReaders.length
        ? '- Prefer ' +
          fileReaders.join(', ') +
          ' for listing a directory, reading a file, or searching names and contents. Pass a directory separately from the glob or search pattern.'
        : '',
      root && !chat && tools.has('read')
        ? '- Project tools load directory instructions as needed. If a tool reports that instructions were loaded, apply them to that directory and retry the operation.'
        : '',
      tools.has('read') && (hasCommand || tools.has('nisyro'))
        ? '- Use read or grep with full_output_path for a saved tool result. Use ls or find on its parent directory. Saved output is read-only and limited to this session and its subagents. These files remain on this application host even in an SSH session. If output_truncated is true, the stored output is incomplete.'
        : '',
      root && full
        ? '- Use absolute paths for ordinary files outside the workspace directories on the execution host.'
        : root && !remote && (tools.has('read') || tools.has('ls'))
          ? '- For an ordinary local file or directory outside the workspace, give the available read, ls, find, or grep tool its actual absolute path. Protected paths and other sessions’ private storage are excluded.'
          : '',
      root && remote && !full
        ? '- Scoped file tools operate on the SSH project. Use the actual SSH project path. Use a separate local session for local files.'
        : '',
      fileWriters.length
        ? '- Use ' +
          fileWriters.join(', ') +
          ' for the corresponding edits. Choose the exact target and replacement text. Check that a file exists before replacing existing content.'
        : '',
      mode === 'auto-approval' && root
        ? remote
          ? '- Every addition, edit, or deletion on the SSH project requires approval.'
          : '- Local creation and edits inside the listed roots can run directly. Deleting a file or modifying an existing file outside those roots requires approval. Creating an external file or directory requires permission for its exact parent and does not overwrite an existing target.'
        : '',
      mode === 'approval' && fileWriters.length
        ? '- File writes, edits, directory creation, and file deletion require approval. Local sessions may also use absolute paths for ordinary external targets.'
        : '',
      workspace && tools.has('download_file')
        ? '- Use download_file for the original binary from a public HTTPS URL, up to 5 MiB. ' +
          (chat
            ? `Save deliverables under ${workspace} and intermediate files under ${root}.`
            : `Save downloads under ${root}.`) +
          ' For a redirect, make a new call with the returned URL and the same intended destination.' +
          (permissionGates.download(mode, remote) === 'ask'
            ? ' The download requires approval.'
            : '')
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
    hasCommand
      ? [
          '## Commands and the file sandbox',
          '- command runs a shell command in the working directory. ' +
            (!remote && shell === 'powershell'
              ? [
                  '- Selected shell: Windows PowerShell 5.1. The && and || operators are unsupported; use separate statements and explicit success checks.',
                  '- Use $env:VAR and single quotes for literals/regex. Do not use Bash export, /dev/null, heredocs, sed -i, or backslash quoting. Do not wrap ordinary commands in powershell -Command or cmd /c.',
                  "- Start multi-statement scripts with $ErrorActionPreference = 'Stop'. Check $LASTEXITCODE after native programs, or enable $PSNativeCommandUseErrorActionPreference when available.",
                ].join('\n')
              : !remote && shell === 'sh'
                ? 'Selected shell: POSIX sh. Use POSIX shell syntax; Bash arrays, [[ ... ]] and process substitution are unavailable.'
                : remote || process.platform !== 'win32' || (full && shell !== 'cmd')
                  ? 'Use Bash syntax.'
                  : 'Native commands use cmd.exe syntax. Use double quotes around paths or search strings that contain spaces.'),
          '- Avoid using the shell to run find, grep, cat, head, tail, sed, awk, or echo, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task. Instead, use the appropriate dedicated tool.',
          root && !chat
            ? '- For a Git project, try git status --short, git diff --stat, or git log --oneline -10. Use gh pr checks with the actual PR number to inspect CI. A Git or GitHub command may require an installed CLI, a repository, or credentials.'
            : '',
          workspace
            ? '- For supported searches and filters, start with rg -ni -g "*.ts" "TODO" ' +
              workspace +
              ' | head -n 20, rg --files ' +
              workspace +
              ' | wc -l, or head -n 30 "' +
              workspace +
              '/file.txt". Substitute an existing path and the relevant pattern. For JSON, use jq -r .name "' +
              workspace +
              '/package.json" with a simple field selector.'
            : '',
          root && !remote && windowsSandbox
            ? '- For plain HTTP, use curl -fsSL URL for a GET.' +
              (httpsTool ? ` Use ${httpsTool} for HTTPS.` : '')
            : root && !remote
              ? '- For public HTTP, use curl -fsSL URL for a GET or curl -sI URL for headers. Quote URLs with query strings. Use curl -G --data-urlencode "q=search term" URL to add a query parameter, or wget -qO- URL for a GET to stdout.'
              : '',
          remote
            ? '- In an SSH session, command network requests originate from the project host. The available web tools originate from this application host.'
            : '',
          mode === 'plan'
            ? '- The file sandbox is read-only. Keep results on stdout; any attempt to write a file is refused by the operating system.'
            : '',
          workspace && !remote && mode !== 'plan'
            ? '- For a simple local file copy inside scope, use cp with one source and one destination, such as cp "' +
              workspace +
              '/source.txt" "' +
              root +
              '/copy.txt". Use file tools for text edits.'
            : '',
          root
            ? '- The sandbox covers file effects only: the network stays available, and the writable roots are the session directories listed above. Writes elsewhere fail with an access error instead of being silently ignored.'
            : '',
          root && !remote && windowsSandbox && mode !== 'plan'
            ? '- Windows system TLS (Schannel) cannot acquire credentials inside this sandbox: curl.exe and Invoke-WebRequest fail at the handshake with SEC_E_NO_CREDENTIALS (exit code 35), and TLS flags on curl do not help. When a shell command genuinely needs HTTPS, retry it once with sandbox_permissions danger-full-access and a justification; that retry runs outside the sandbox and asks for approval.'
            : '',
          mode === 'plan'
            ? '- Do not request escalation in plan mode.'
            : full
              ? '- Native commands start in the working directory listed above. Use actual file paths as arguments and prefer the file tools for inspection and edits.'
              : '- Confined commands start in the working directory listed above and see the real files, read-only except for the session roots. When a required step is denied, retry the exact command once with sandbox_permissions (the narrowest wider mode that suffices) and justification; the retry asks the user for approval.',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    web.length || tools.has('read_skill') || tools.has('session_read') || tools.has('nisyro')
      ? [
          '## Web, connectors, skills, and sessions',
          web.length
            ? '- Prefer ' +
              web.join(' and ') +
              ' for web queries. Use a connection’s available read tools for its data. Non-public network access follows the current permission mode. If the selected web search provider is unavailable, use a known public URL or report that search is unavailable.'
            : '',
          web.length && permissionGates.webSearch[mode] === 'ask'
            ? '- The app checks web search and fetch approvals before accessing the provider or target.'
            : '',
          tools.has('read_skill')
            ? '- Call read_skill to list or read enabled skills before following a specialised workflow.'
            : '',
          tools.has('session_read')
            ? chat
              ? '- Use session_search and session_read for other ordinary chats when available. Their approval applies only to that session operation.'
              : '- Use session_search and session_read for eligible sessions in this project when available.'
            : '',
          tools.has('nisyro')
            ? mode === 'plan'
              ? '- Call nisyro help for read-only app commands, workspace resource reads, and release_document cleanup. Planning does not allow workspace changes or preparing a local document job.'
              : '- Call the nisyro tool with command help to inspect app command parameters. The app checks approval for each operation that needs it.'
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    hasCommand && !full
      ? 'Use direct, scoped commands. Separate unrelated actions. Prefer web_fetch for public pages when available. Never work around a PERMISSION_DENIED result. If blocked, follow the suggested alternative.'
      : '',
    recovery,
  ].filter(Boolean);
}
