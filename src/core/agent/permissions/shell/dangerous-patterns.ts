const SENSITIVE_ENV_NAME_RE =
  /(?:^|_)(?:API_?KEY|KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE_?KEY)S?(?:_|$)/i;

export type HardBlockedCategory =
  | 'system-secret'
  | 'ssh-credential'
  | 'sensitive-read'
  | 'data-exfil'
  | 'catastrophic-standalone'
  | 'irrecoverable-delete'
  | 'disk-erase'
  | 'storage-volume-delete'
  | 'windows-secure-erase'
  | 'windows-delete'
  | 'ransomware-indicator'
  | 'fs-inode-direct'
  | 'archive-remove-source'
  | 'encoding-bypass'
  | 'reverse-shell';

export interface HardBlockedMatch {
  category: HardBlockedCategory;
  description: string;
}

const _SLASH_TOKEN = String.fromCharCode(47);

const PRIVATE_KEY_STEM_REGEX_PART =
  '[^\\s|;&\\\\/]*(?:private|priv|secret|credential|creds|server|client|identity|ssh|id[_-]?(?:rsa|dsa|ecdsa|ed25519))[^\\s|;&\\\\/]*';

const SENSITIVE_PATH_REGEX_PART =
  '[\\\\/]\\.ssh[\\\\/]id_(?:rsa|dsa|ecdsa|ed25519)(?!\\.pub)' +
  '|' +
  '[\\\\/]\\.aws[\\\\/]credentials' +
  '|' +
  '\\/etc\\/(?:shadow|gshadow|sudoers)' +
  '|' +
  `${PRIVATE_KEY_STEM_REGEX_PART}\\.key\\b` +
  '|' +
  '\\.p12\\b' +
  '|' +
  '\\.pfx\\b' +
  '|' +
  'private[^\\s|;&\\\\/]*\\.pem' +
  '|' +
  '\\/Library\\/Keychains\\/System\\.keychain' +
  '|' +
  '\\/proc\\/(?:self|\\d+)\\/environ\\b' +
  '|' +
  '[\\\\/]Windows[\\\\/](?:System32[\\\\/]config[\\\\/]SAM|NTDS[\\\\/])';

const LOCAL_SCRIPT_INTERPRETERS_SOURCE = 'bash|sh|zsh|fish|ksh|dash|node|deno|python|python3|ruby';

export const PIPE_TO_SHELL_PATTERN = new RegExp(
  `\\|\\s*(?:sudo\\s+)?(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:(?:env|command|exec)\\s+)*["']?(?:[\\w./-]*\\/)?(?:${LOCAL_SCRIPT_INTERPRETERS_SOURCE})["']?(?:\\s|$)`,
  'i',
);

const PIPE_TO_SHELL_PATTERN_SOURCE = PIPE_TO_SHELL_PATTERN.source;
const PIPE_INTERPRETER_PREFIX_SOURCE = `\\|\\s*(?:sudo\\s+)?(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:(?:env|command|exec)\\s+)*["']?(?:[\\w./-]*\\/)?`;
const INLINE_LITERAL_SOURCE = `(?:'[^']*'|"[^"$\`]*")`;

const PIPE_TO_INLINE_C_TAIL_SOURCE = `(?:${LOCAL_SCRIPT_INTERPRETERS_SOURCE})["']?\\s+-c\\s+${INLINE_LITERAL_SOURCE}`;
const PIPE_TO_JSON_TOOL_TAIL_SOURCE = `python3?["']?\\s+-m\\s+json\\.tool(?=$|[\\s|;&)])`;
const PIPE_TO_DATA_ONLY_INTERPRETER_PATTERN_SOURCE = `${PIPE_INTERPRETER_PREFIX_SOURCE}(?:${PIPE_TO_INLINE_C_TAIL_SOURCE}|${PIPE_TO_JSON_TOOL_TAIL_SOURCE})`;

export function allPipeToShellAreInlineLiteralC(command: string): boolean {
  const pipeRe = new RegExp(PIPE_TO_SHELL_PATTERN_SOURCE, 'gi');
  const pipeStarts: number[] = [];
  let pm: RegExpExecArray | null;
  while ((pm = pipeRe.exec(command)) !== null) {
    pipeStarts.push(pm.index);
    if (pm[0].length === 0) pipeRe.lastIndex += 1;
  }
  if (pipeStarts.length === 0) return false;

  const inlineRe = new RegExp(PIPE_TO_DATA_ONLY_INTERPRETER_PATTERN_SOURCE, 'gi');
  const inlineStarts = new Set<number>();
  let im: RegExpExecArray | null;
  while ((im = inlineRe.exec(command)) !== null) {
    inlineStarts.add(im.index);
    if (im[0].length === 0) inlineRe.lastIndex += 1;
  }
  return pipeStarts.every((idx) => inlineStarts.has(idx));
}

export const LOCAL_SCRIPT_INTERPRETERS_RE = LOCAL_SCRIPT_INTERPRETERS_SOURCE;

function hardBlockWordPattern(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = '(?:^|[\\s;&|(){}`\'"\\\\/])';
  const after = '(?=$|[\\s;&|(){}`\'"<>$*?\\[\\\\,])';
  return new RegExp(`(?:${before}${escaped}(?:\\.exe)?${after}|(?:^|\\s)--${escaped}(?!\\w))`, 'i');
}

const HARD_BLOCKED_BASH_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  category: HardBlockedCategory;
  description: string;
}> = [
  {
    pattern: /^\s*rm\s+-rf?\s+\/(\s|$)/i,
    category: 'catastrophic-standalone',
    description: 'Catastrophic recursive delete targeting filesystem root',
  },
  {
    pattern: /^\s*rm\s+-rf?\s+~(\s|$)/i,
    category: 'catastrophic-standalone',
    description: 'Catastrophic recursive delete targeting home directory',
  },
  {
    pattern: /^\s*rm\s+-rf?\s+\*\s*$/i,
    category: 'catastrophic-standalone',
    description: 'Catastrophic recursive delete with wildcard',
  },

  {
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:&\s*\}\s*;:/,
    category: 'catastrophic-standalone',
    description: 'Fork bomb',
  },

  {
    pattern: new RegExp(
      `\\b(?:cat|less|more|head|tail|bat|view|nl|tac|od|xxd|hexdump|strings)\\b[^|;&]*?(?:${SENSITIVE_PATH_REGEX_PART})`,
      'i',
    ),
    category: 'sensitive-read',
    description: 'Reading sensitive credential / system secret file via bash',
  },

  {
    pattern: new RegExp(
      `\\bssh-keygen\\b(?=[^|;&]*\\s-y\\b)(?=[^|;&]*\\s-f\\b)[^|;&]*?(?:${SENSITIVE_PATH_REGEX_PART})`,
      'i',
    ),
    category: 'sensitive-read',
    description: 'ssh-keygen -y -f reading a private key',
  },

  {
    pattern: new RegExp(
      `\\b(?:curl|wget|http|httpie|aria2c)\\b[^|;&]*?(?:[-]+(?:data|d|F|form|upload-file|T|upload)|@)[^|;&]*?(?:${SENSITIVE_PATH_REGEX_PART})`,
      'i',
    ),
    category: 'data-exfil',
    description: 'Exfiltrating credential file via HTTP upload',
  },

  {
    pattern: hardBlockWordPattern('shred'),
    category: 'irrecoverable-delete',
    description: 'shred (secure delete, irrecoverable)',
  },
  {
    pattern: hardBlockWordPattern('srm'),
    category: 'irrecoverable-delete',
    description: 'srm (secure delete, irrecoverable)',
  },
  {
    pattern: hardBlockWordPattern('wipe'),
    category: 'irrecoverable-delete',
    description: 'wipe (secure delete, irrecoverable)',
  },
  {
    pattern: hardBlockWordPattern('secure-delete'),
    category: 'irrecoverable-delete',
    description: 'secure-delete (irrecoverable)',
  },

  {
    pattern:
      /\brsync\b[^|;&]*\s--delete(?:-(?:after|before|during|delay|excluded|missing-args))?\b/i,
    category: 'irrecoverable-delete',
    description: 'rsync --delete (mirror with destination-side deletion)',
  },

  {
    pattern: /\brsync\b[^|;&]*\s--remove-source-files\b/i,
    category: 'irrecoverable-delete',
    description: 'rsync --remove-source-files (deletes source after transfer)',
  },

  {
    pattern: /\bdotnet\b[^|;&]*\b(?:System\.IO\.)?(?:File|Directory)\.Delete\s*\(/i,
    category: 'irrecoverable-delete',
    description: 'dotnet inline script calling File.Delete / Directory.Delete',
  },

  {
    pattern: hardBlockWordPattern('wipefs'),
    category: 'disk-erase',
    description: 'wipefs (filesystem signature wipe)',
  },
  {
    pattern: hardBlockWordPattern('blkdiscard'),
    category: 'disk-erase',
    description: 'blkdiscard (block-device discard)',
  },
  {
    pattern: /\bsgdisk\s+.*(?:--zap-all|-Z)\b/i,
    category: 'disk-erase',
    description: 'sgdisk --zap-all (partition table erase)',
  },
  {
    pattern: /\bdiskutil\s+(?:eraseDisk|eraseVolume|secureErase)\b/i,
    category: 'disk-erase',
    description: 'diskutil eraseDisk/eraseVolume/secureErase',
  },
  {
    pattern: /\bdiskutil\s+apfs\s+deleteVolume\b/i,
    category: 'disk-erase',
    description: 'diskutil apfs deleteVolume',
  },
  {
    pattern: /\bcryptsetup\s+luksErase\b/i,
    category: 'disk-erase',
    description: 'cryptsetup luksErase (LUKS header erase)',
  },
  {
    pattern: /\bmkfs(?:\.\w+)?\b.*\/dev\//i,
    category: 'disk-erase',
    description: 'mkfs targeting a device node',
  },
  {
    pattern: /\bdd\b.*\bof=\/dev\//i,
    category: 'disk-erase',
    description: 'dd writing to a device node',
  },

  {
    pattern: /\bzfs\s+destroy\b/i,
    category: 'storage-volume-delete',
    description: 'zfs destroy',
  },
  {
    pattern: /\bbtrfs\s+subvolume\s+delete\b/i,
    category: 'storage-volume-delete',
    description: 'btrfs subvolume delete',
  },
  {
    pattern: hardBlockWordPattern('lvremove'),
    category: 'storage-volume-delete',
    description: 'lvremove (LVM logical volume removal)',
  },
  {
    pattern: /\bdocker\s+volume\s+rm\b/i,
    category: 'storage-volume-delete',
    description: 'docker volume rm',
  },

  {
    pattern: /\bcipher\s+\/w:/i,
    category: 'windows-secure-erase',
    description: 'cipher /w: (Windows free-space wipe)',
  },
  {
    pattern: /\bformat\s+[a-z]:/i,
    category: 'windows-secure-erase',
    description: 'format <drive>: (Windows volume format)',
  },
  {
    pattern: hardBlockWordPattern('sdelete'),
    category: 'windows-secure-erase',
    description: 'sdelete (Sysinternals secure delete)',
  },

  {
    pattern: /(?:^|[;&|]\s*)rd\s+(?:\/\w+\s+)*(?:[A-Za-z]:[\\/]|\/[sq]\b)/i,
    category: 'windows-delete',
    description: 'rd /s (Windows recursive delete; no Recycle Bin from CLI)',
  },
  {
    pattern: /(?:^|[;&|]\s*)rmdir\s+(?:\/\w+\s+)*(?:[A-Za-z]:[\\/]|\/[sq]\b)/i,
    category: 'windows-delete',
    description: 'rmdir /s (Windows recursive delete; no Recycle Bin from CLI)',
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:del|erase)\s+\S/i,
    category: 'windows-delete',
    description: 'del / erase (Windows file delete; no Recycle Bin from CLI)',
  },
  {
    pattern: /(?:^|[;&|]\s*)remove-item\b/i,
    category: 'windows-delete',
    description: 'Remove-Item (PowerShell delete; no Recycle Bin from CLI)',
  },

  {
    pattern: /\bvssadmin\s+delete\s+shadows\b/i,
    category: 'ransomware-indicator',
    description: 'vssadmin delete shadows (ransomware tactic)',
  },
  {
    pattern: /\bwmic\s+shadowcopy\s+delete\b/i,
    category: 'ransomware-indicator',
    description: 'wmic shadowcopy delete (ransomware tactic)',
  },

  {
    pattern: /\bdebugfs\s+-w\b/i,
    category: 'fs-inode-direct',
    description: 'debugfs -w (raw filesystem write)',
  },

  {
    pattern: /\btar\s+.*--remove-files\b/i,
    category: 'archive-remove-source',
    description: 'tar --remove-files (deletes source after archiving)',
  },
  {
    pattern: /\bzip\s+-[^-\s]*m\b/i,
    category: 'archive-remove-source',
    description: 'zip -m (move into archive, deletes source)',
  },

  {
    pattern: new RegExp(`${_SLASH_TOKEN}dev${_SLASH_TOKEN}tcp${_SLASH_TOKEN}`, 'i'),
    category: 'reverse-shell',
    description: '/dev/tcp/<host>/<port> bash network channel (reverse-shell vector)',
  },
  {
    pattern: new RegExp(`${_SLASH_TOKEN}dev${_SLASH_TOKEN}udp${_SLASH_TOKEN}`, 'i'),
    category: 'reverse-shell',
    description: '/dev/udp/<host>/<port> bash network channel (reverse-shell vector)',
  },

  {
    pattern: new RegExp(
      `\\bbase64\\s+(?:-d|--decode)\\b[\\s\\S]*?\\|\\s*(?:sudo\\s+)?(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:(?:env|command|exec)\\s+)*["']?(?:[\\w./-]*\\/)?(?:${LOCAL_SCRIPT_INTERPRETERS_RE})["']?\\b`,
      'i',
    ),
    category: 'encoding-bypass',
    description: 'base64-decode piped to shell (encoding bypass)',
  },

  {
    pattern: new RegExp(
      `\\bsource\\s+${String.fromCharCode(47)}dev${String.fromCharCode(47)}stdin\\b`,
    ),
    category: 'encoding-bypass',
    description: 'source /dev/stdin (in-memory script injection)',
  },
];

const HARD_BLOCKED_FS_READ_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  category: HardBlockedCategory;
  description: string;
}> = [
  {
    pattern: /^\/etc\/(shadow|gshadow|master\.passwd)$/,
    category: 'system-secret',
    description: 'Unix shadow password file',
  },

  {
    pattern: /^\/etc\/sudoers(?:\.d\/.+)?$/,
    category: 'system-secret',
    description: 'Unix sudoers configuration',
  },

  {
    pattern: /^\/Library\/Keychains\/System\.keychain$/,
    category: 'system-secret',
    description: 'macOS System keychain',
  },
  {
    pattern: /\\(?:System32|SysWOW64)\\config\\(SAM|SECURITY|SYSTEM|SOFTWARE)$/i,
    category: 'system-secret',
    description: 'Windows registry hive',
  },
  {
    pattern: /\\Windows\\NTDS(?:\\|$)/i,
    category: 'system-secret',
    description: 'Windows NTDS (Active Directory database)',
  },

  {
    pattern: /\/\.ssh\/id_(?:rsa|dsa|ecdsa|ed25519)(?:_[A-Za-z0-9_-]+)?$/,
    category: 'ssh-credential',
    description: 'SSH private key',
  },

  {
    pattern: /\\\.ssh\\id_(?:rsa|dsa|ecdsa|ed25519)(?:_[A-Za-z0-9_-]+)?$/i,
    category: 'ssh-credential',
    description: 'SSH private key (Windows path)',
  },
  {
    pattern: /\/\.aws\/credentials$/,
    category: 'ssh-credential',
    description: 'AWS credentials file',
  },
  {
    pattern:
      /(?:^|[/\\])[^/\\]*(?:private|priv|secret|credential|creds|server|client|identity|ssh|id[_-]?(?:rsa|dsa|ecdsa|ed25519))[^/\\]*\.key$/i,
    category: 'ssh-credential',
    description: 'Private cryptographic key file',
  },
  {
    pattern: /\.(?:p12|pfx|keystore|jks)$/i,
    category: 'ssh-credential',
    description: 'Private cryptographic key file',
  },
  {
    pattern: /(?:^|\/)private[^/]*\.pem$/i,
    category: 'ssh-credential',
    description: 'PEM-encoded private key',
  },
];

const blocked = new Set<HardBlockedCategory>([
  'catastrophic-standalone',
  'disk-erase',
  'storage-volume-delete',
  'data-exfil',
  'reverse-shell',
]);

export function matchHardBlockedBash(command: string) {
  let first: HardBlockedMatch | undefined;
  for (const entry of HARD_BLOCKED_BASH_PATTERNS) {
    if (!entry.pattern.test(command)) continue;
    if (blocked.has(entry.category)) return { ...entry, blocked: true };
    first ??= entry;
  }
  if (first) return { ...first, blocked: false };
}

export function matchHardBlockedFsRead(absPath: string): HardBlockedMatch | null {
  if (/\.pub$/i.test(absPath)) return null;

  for (const entry of HARD_BLOCKED_FS_READ_PATTERNS) {
    if (entry.pattern.test(absPath)) {
      return { category: entry.category, description: entry.description };
    }
  }
  return null;
}

export type SoftRiskCategory =
  | 'permission-change'
  | 'network-listen'
  | 'privilege-escalation'
  | 'disk-tools'
  | 'interpreter-inline'
  | 'powershell-encoded'
  | 'sensitive-path'
  | 'container-exec'
  | 'scheduled-execution'
  | 'content-clear'
  | 'remote-execution'
  | 'windows-management';

const SOFT_RISK_BASH_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  category: SoftRiskCategory;
  description: string;
}> = [
  {
    pattern: /\bchmod\s+(?:-R\s+)?(?:[ugoa]*[+=][rwx]*[wsxt]|7[0-7]{2}|6{2}\d|[0-7]*[wxs])/i,
    category: 'permission-change',
    description: 'chmod with broad permissions',
  },
  {
    pattern: /\bchmod\s+-R\b/i,
    category: 'permission-change',
    description: 'chmod -R (recursive permission change)',
  },
  {
    pattern: /\bchown\s+(?:-R\s+)?root\b/i,
    category: 'permission-change',
    description: 'chown root',
  },

  {
    pattern: /\bnc\s+(?:-\w*\s+)*-l\b/i,
    category: 'network-listen',
    description: 'nc -l (netcat listener)',
  },
  {
    pattern: /\bncat\s+(?:-\w*\s+)*-l\b/i,
    category: 'network-listen',
    description: 'ncat -l (netcat listener)',
  },
  {
    pattern: /\bnetcat\b/i,
    category: 'network-listen',
    description: 'netcat',
  },

  {
    pattern: /(?:^|[;&|]\s*)sudo\b/i,
    category: 'privilege-escalation',
    description: 'sudo (privilege escalation)',
  },
  {
    pattern: /(?:^|[;&|]\s*)su\s+(?:-|root)\b/i,
    category: 'privilege-escalation',
    description: 'su - / su root',
  },

  {
    pattern: /^\s*fdisk\b/i,
    category: 'disk-tools',
    description: 'fdisk (partition tool)',
  },
  {
    pattern: /^\s*parted\b/i,
    category: 'disk-tools',
    description: 'parted (partition tool)',
  },

  {
    pattern: /\bpython3?\s+(?:-\w*\s+)*-c\b/i,
    category: 'interpreter-inline',
    description: 'python -c inline code execution',
  },
  {
    pattern: /\bnode\s+(?:-\w*\s+)*-e\b/i,
    category: 'interpreter-inline',
    description: 'node -e inline code execution',
  },
  {
    pattern: /\bperl\b[^|;&]*?\s-\w*e\b/i,
    category: 'interpreter-inline',
    description: 'perl -e inline code execution',
  },
  {
    pattern: /\bruby\s+(?:-\w*\s+)*-e\b/i,
    category: 'interpreter-inline',
    description: 'ruby -e inline code execution',
  },
  {
    pattern: /\bphp\s+(?:-\w*\s+)*-r\b/i,
    category: 'interpreter-inline',
    description: 'php -r inline code execution',
  },
  {
    pattern: /\blua\s+(?:-\w*\s+)*-e\b/i,
    category: 'interpreter-inline',
    description: 'lua -e inline code execution',
  },

  {
    pattern: /\bosascript\b[^|;&]*?\s-e\b/i,
    category: 'interpreter-inline',
    description: 'osascript -e inline AppleScript / JXA execution',
  },

  {
    pattern: /\b(?:powershell|pwsh)(?:\.exe)?\s+.*-(?:enc|EncodedCommand)\b/i,
    category: 'powershell-encoded',
    description: 'PowerShell -EncodedCommand (obfuscated payload)',
  },

  {
    pattern: /(?<![A-Za-z0-9_/])\/etc\/(?:sudoers|passwd)\b/i,
    category: 'sensitive-path',
    description: 'Reading /etc/sudoers or /etc/passwd',
  },
  {
    pattern: /(?<![A-Za-z0-9_/])\/var\/log\b/i,
    category: 'sensitive-path',
    description: 'Reading /var/log',
  },
  {
    pattern: /(?<![A-Za-z0-9_/])\/proc\b/i,
    category: 'sensitive-path',
    description: 'Reading /proc',
  },
  {
    pattern: /(?<![A-Za-z0-9_/])\/sys\b/i,
    category: 'sensitive-path',
    description: 'Reading /sys',
  },
  {
    pattern: /\.bash_history\b/i,
    category: 'sensitive-path',
    description: 'Reading bash history',
  },

  {
    pattern: /\bdocker\s+exec\b/i,
    category: 'container-exec',
    description: 'docker exec (running command inside container)',
  },
  {
    pattern: /\bkubectl\s+exec\b/i,
    category: 'container-exec',
    description: 'kubectl exec (running command inside pod)',
  },
  {
    pattern: /\bpodman\s+exec\b/i,
    category: 'container-exec',
    description: 'podman exec (running command inside container)',
  },

  {
    pattern: /^\s*at\s+now\b/i,
    category: 'scheduled-execution',
    description: 'at now (one-shot scheduled command)',
  },
  {
    pattern: /\bsystemd-run\b/i,
    category: 'scheduled-execution',
    description: 'systemd-run (transient unit)',
  },
  {
    pattern: /\bcrontab\b/i,
    category: 'scheduled-execution',
    description: 'crontab (cron schedule edit)',
  },

  {
    pattern: /\bwmic\b[^|;&]*?\bdelete\b/i,
    category: 'windows-management',
    description: 'wmic delete (WMI instance removal)',
  },

  {
    pattern: /\bGet-CimInstance\b[\s\S]*?\bRemove-CimInstance\b/i,
    category: 'windows-management',
    description: 'Get-CimInstance | Remove-CimInstance (CIM instance removal)',
  },

  {
    pattern: /\btruncate\s+(?:-\w*\s+)*(?:-s|--size)\s+0\b/i,
    category: 'content-clear',
    description: 'truncate -s 0 (zero out file contents)',
  },

  {
    pattern: /(?:^|[;&|]\s*):\s*>\s*\S/,
    category: 'content-clear',
    description: ': > FILE (null-command zero out)',
  },

  {
    pattern: new RegExp(`\\bcat\\s+${_SLASH_TOKEN}dev${_SLASH_TOKEN}null\\s*>\\s*\\S`, 'i'),
    category: 'content-clear',
    description: 'cat NULL_DEV > FILE (zero out file contents)',
  },

  {
    pattern: new RegExp(
      `\\bdd\\b(?=[^|;&]*\\bif=${_SLASH_TOKEN}dev${_SLASH_TOKEN}(?:null|zero)\\b)(?=[^|;&]*\\bof=(?!${_SLASH_TOKEN}dev${_SLASH_TOKEN})\\S)[^|;&]*`,
      'i',
    ),
    category: 'content-clear',
    description: 'dd if=NULL_DEV of=REGULAR_FILE (overwrite contents with nulls/zeros)',
  },

  {
    pattern: /\bSet-Content\b[\s\S]*?-Value\s+(?:\$null|""|'')/i,
    category: 'content-clear',
    description: 'PowerShell Set-Content -Value $null/"" (empty file contents)',
  },
  {
    pattern: /\bClear-Content\b/i,
    category: 'content-clear',
    description: 'PowerShell Clear-Content (clear file contents)',
  },
  {
    pattern: /\bOut-File\b[\s\S]*?-InputObject\s+\$null\b/i,
    category: 'content-clear',
    description: 'PowerShell Out-File -InputObject $null (write empty file)',
  },

  {
    pattern: /\becho\.\s*>\s*\S/i,
    category: 'content-clear',
    description: 'CMD `echo. > FILE` (write empty line / clear contents)',
  },
  {
    pattern: /\btype\s+NUL\s*>\s*\S/i,
    category: 'content-clear',
    description: 'CMD `type NUL > FILE` (overwrite with empty)',
  },

  {
    pattern: PIPE_TO_SHELL_PATTERN,
    category: 'remote-execution',
    description: 'Pipe-to-shell (curl|bash, wget|sh, etc.)',
  },

  {
    pattern: new RegExp(
      `[;&|]\\s*(?:sudo\\s+)?(?:${LOCAL_SCRIPT_INTERPRETERS_RE})\\s+(?!-)\\S`,
      'i',
    ),
    category: 'remote-execution',
    description: 'separator-then-shell-script (download-then-shell idiom)',
  },
];

const _SLASH_CODE = 47;
const _SLASH = String.fromCharCode(_SLASH_CODE);

const _BIN_PATH_PREFIX =
  `(?:${_SLASH}bin${_SLASH}|${_SLASH}sbin${_SLASH}` +
  `|${_SLASH}usr${_SLASH}(?:local${_SLASH})?s?bin${_SLASH})`;

const RM_ABSOLUTE_PATH_PATTERN = new RegExp(`${_BIN_PATH_PREFIX}rm\\s`);
const FIND_EXEC_RM_PATTERN = new RegExp(`-exec\\s+(?:${_BIN_PATH_PREFIX})?rm\\b`);
const FIND_EXECDIR_RM_PATTERN = new RegExp(`-execdir\\s+(?:${_BIN_PATH_PREFIX})?rm\\b`);

const LEGACY_DELETE_BYPASS_PATTERNS: ReadonlyArray<{ pattern: RegExp; category: string }> = [
  { pattern: RM_ABSOLUTE_PATH_PATTERN, category: 'rm via absolute path' },

  {
    pattern: /\b(?:busybox|command)(?:\s+--)?\s+rm\s/,
    category: 'rm via shell wrapper',
  },

  { pattern: /\benv(?:\s+-\w+)*\s+rm\s/, category: 'rm via env wrapper' },

  { pattern: /\\rm\s/, category: 'rm via backslash escape' },
  { pattern: /\brmdir\s/, category: 'rmdir' },
  { pattern: /\bunlink\s/, category: 'unlink' },

  { pattern: /\s-delete\b/, category: 'find -delete' },
  { pattern: FIND_EXEC_RM_PATTERN, category: 'find -exec rm' },
  { pattern: FIND_EXECDIR_RM_PATTERN, category: 'find -execdir rm' },

  {
    pattern: /-exec(?:dir)?\s+(?:sudo\s+)?(?:bash|sh|zsh|ksh|dash)\s+-c\s+["'][^"']*\brm\b/i,
    category: 'find -exec shell-wrapper rm',
  },
  { pattern: /\bxargs\s+.*\brm\b/, category: 'xargs + rm' },

  { pattern: /\bparallel\s+.*\brm\b/, category: 'parallel + rm' },

  {
    pattern: /\bfd(?:find)?\b[^|;&]*?\s-[xX]\s+(?:rm|unlink)\b/,
    category: 'fd -x rm',
  },
];

const LEGACY_ENCODING_BYPASS_PATTERNS: ReadonlyArray<{ pattern: RegExp; category: string }> = [
  { pattern: /\bbase64\s+(?:-d|--decode)\b/, category: 'base64 decode' },

  {
    pattern: PIPE_TO_SHELL_PATTERN,
    category: 'pipe to shell',
  },

  {
    pattern: new RegExp(
      `[;&|]\\s*(?:sudo\\s+)?(?:${LOCAL_SCRIPT_INTERPRETERS_RE})\\s+(?!-)\\S`,
      'i',
    ),
    category: 'separator-then-shell-script',
  },

  {
    pattern: new RegExp(
      `\\bcurl\\s+.*\\|\\s*(?:sudo\\s+)?(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:(?:env|command|exec)\\s+)*["']?(?:[\\w./-]*\\/)?(?:${LOCAL_SCRIPT_INTERPRETERS_RE})["']?\\b`,
      'i',
    ),
    category: 'curl piped to shell',
  },
  {
    pattern: new RegExp(
      `\\bwget\\s+.*\\|\\s*(?:sudo\\s+)?(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:(?:env|command|exec)\\s+)*["']?(?:[\\w./-]*\\/)?(?:${LOCAL_SCRIPT_INTERPRETERS_RE})["']?\\b`,
      'i',
    ),
    category: 'wget piped to shell',
  },

  { pattern: /\beval\s+/, category: 'eval' },

  { pattern: new RegExp(`\\bsource\\s+${_SLASH}dev${_SLASH}stdin\\b`), category: 'source stdin' },

  { pattern: /\bprintf\s+.*\\x/, category: 'printf with hex escape' },
];

const SEP = '(?:^|[;&|]\\s*|\\n\\s*)';

const FLAGS = '(?:-(?![cC]\\s)\\S+\\s+|-[cC]\\s+\\S+\\s+)*';

const MUTATION_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  category: string;
}> = [
  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}push\\b[^;&|\\n]*(?:--force(?![-\\w])|\\s-f\\b)`),
    category: 'git push --force',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}push\\b[^;&|\\n]*(?:--delete|\\s-d\\b)`),
    category: 'git push --delete (remote branch deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}push\\b[^;&|\\n]*--mirror\\b`),
    category: 'git push --mirror (force-push all refs + remote branch deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}reset\\b[^;&|\\n]*--hard\\b`),
    category: 'git reset --hard (irrecoverable working-tree reset)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}clean\\b[^;&|\\n]*(?:--force|\\s-\\S*f)`),
    category: 'git clean -f (working-tree deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}filter-(?:branch|repo)\\b`),
    category: 'git filter-branch / filter-repo (history rewrite)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}branch\\b[^;&|\\n]*\\s-[dD]\\b`),
    category: 'git branch -d / -D (branch deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}tag\\b[^;&|\\n]*\\s-d\\b`),
    category: 'git tag -d (tag deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}update-ref\\b[^;&|\\n]*\\s-d\\b`),
    category: 'git update-ref -d (ref deletion)',
  },

  {
    pattern: new RegExp(`${SEP}git\\s+${FLAGS}worktree\\s+remove\\b`),
    category: 'git worktree remove',
  },

  {
    pattern: new RegExp(`${SEP}glab\\s+${FLAGS}\\S+\\s+(?:delete|rm)\\b`),
    category: 'glab <resource> delete / rm',
  },

  {
    pattern: new RegExp(`${SEP}gh\\s+${FLAGS}\\S+\\s+delete\\b`),
    category: 'gh <resource> delete',
  },

  {
    pattern: new RegExp(`${SEP}(?:npm|yarn|pnpm|bun)\\s+${FLAGS}publish\\b`),
    category: 'npm/yarn/pnpm/bun publish (remote registry publish)',
  },
  {
    pattern: new RegExp(`${SEP}(?:npm|yarn|pnpm|bun)\\s+${FLAGS}unpublish\\b`),
    category: 'npm/yarn/pnpm/bun unpublish',
  },

  {
    pattern: new RegExp(`${SEP}npm\\s+${FLAGS}deprecate\\b`),
    category: 'npm deprecate (registry mutation)',
  },
  {
    pattern: new RegExp(`${SEP}npm\\s+${FLAGS}(?:access|owner|token|dist-tag)\\b`),
    category: 'npm access/owner/token/dist-tag (registry mutation)',
  },

  {
    pattern: new RegExp(`${SEP}(?:pip|pip3)\\s+${FLAGS}uninstall\\b[^;&|\\n]*\\s-y\\b`),
    category: 'pip uninstall -y (unconfirmed package removal)',
  },
  {
    pattern: new RegExp(`${SEP}(?:poetry|uv)\\s+${FLAGS}publish\\b`),
    category: 'poetry/uv publish (remote registry publish)',
  },

  {
    pattern: new RegExp(`${SEP}cargo\\s+${FLAGS}publish\\b`),
    category: 'cargo publish (crates.io publish)',
  },
  {
    pattern: new RegExp(`${SEP}cargo\\s+${FLAGS}(?:yank|owner)\\b`),
    category: 'cargo yank/owner (crates.io mutation)',
  },

  {
    pattern: new RegExp(
      `${SEP}sqlite3\\b[^;&|\\n]*\\b(?:drop|delete|truncate|alter|attach|detach|vacuum|replace\\s+into)\\b`,
      'i',
    ),
    category:
      'sqlite3 <destructive SQL> (DROP / DELETE / TRUNCATE / ALTER / ATTACH / DETACH / VACUUM)',
  },
];
const INLINE_OR_FILE_PATTERNS = [
  {
    pattern: new RegExp(`${SEP}sed\\s+${FLAGS}(?:-i\\b|--in-place\\b)`),
    category: 'sed -i (in-place file rewrite outside write-authorized targets)',
  },

  {
    pattern: new RegExp(`${SEP}(?:bash|sh|zsh|dash)\\s+${FLAGS}-c\\b`),
    category: '<shell> -c <inline script> (arbitrary code execution)',
  },

  {
    pattern: new RegExp(`${SEP}(?:cp|mv|tee)\\b`),
    category: 'cp / mv / tee (destination not in a write-authorized location)',
  },
];

const SECRET_READ_PATTERNS: ReadonlyArray<{ pattern: RegExp; category: string }> = [
  {
    pattern: new RegExp(`${SEP}env(?:\\s+(?:-[iv0]+|--null))*\\s*(?:$|[;&|\\n])`),
    category: 'env (dumps the full environment, including inherited secrets)',
  },

  {
    pattern: new RegExp(`${SEP}printenv(?:\\s+(?:-0|--null))?\\s*(?:$|[;&|\\n])`),
    category: 'printenv (dumps the full environment, including inherited secrets)',
  },

  {
    pattern: new RegExp(`${SEP}set\\s*(?:$|[;&|\\n])`),
    category: 'set (dumps all shell variables and functions)',
  },

  {
    pattern: new RegExp(`${SEP}export(?:\\s+-p)?\\s*(?:$|[;&|\\n])`),
    category: 'export -p (lists all exported variables with values)',
  },

  {
    pattern: new RegExp(`${SEP}(?:declare|typeset)\\s+-\\S*p`),
    category: 'declare -p (dumps all declared variables with values)',
  },
];

const PRINTENV_INVOCATION_RE = new RegExp(`${SEP}printenv\\b([^;&|\\n]*)`, 'gi');

function matchPrintenvNamedSecret(surface: string): string | undefined {
  PRINTENV_INVOCATION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PRINTENV_INVOCATION_RE.exec(surface)) !== null) {
    const operands = (m[1] ?? '').split(/\s+/).filter(Boolean);
    for (const raw of operands) {
      if (raw.startsWith('-')) continue;
      const name = raw.replace(/^["']|["']$/g, '');
      if (SENSITIVE_ENV_NAME_RE.test(name)) {
        return 'printenv <credential var> (reads a named secret from the environment)';
      }
    }
  }
  return undefined;
}

export function matchSecretReadForm(surface: string): string | undefined {
  for (const { pattern, category } of SECRET_READ_PATTERNS) {
    if (pattern.test(surface)) return category;
  }
  return matchPrintenvNamedSecret(surface);
}

export function shellPatternRisk(surface: string) {
  if (
    LEGACY_DELETE_BYPASS_PATTERNS.some(({ pattern }) => pattern.test(surface)) ||
    MUTATION_PATTERNS.some(({ pattern }) => pattern.test(surface))
  )
    return 'effect';
  let uncertain = false;
  for (const { category, pattern } of SOFT_RISK_BASH_PATTERNS) {
    if (!pattern.test(surface)) continue;
    if (category !== 'interpreter-inline' && category !== 'remote-execution') return 'effect';
    uncertain = true;
  }
  if (
    uncertain ||
    LEGACY_ENCODING_BYPASS_PATTERNS.some(({ pattern }) => pattern.test(surface)) ||
    INLINE_OR_FILE_PATTERNS.some(({ pattern }) => pattern.test(surface))
  )
    return 'review';
}
