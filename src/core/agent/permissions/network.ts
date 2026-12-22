import { credentialField } from './credentials';
import { BlockList, isIP } from 'node:net';

const special = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  special.addSubnet(address, prefix);
special.addSubnet('2001::', 23, 'ipv6');
special.addSubnet('2001:db8::', 32, 'ipv6');
special.addSubnet('2002::', 16, 'ipv6');
special.addSubnet('3fff::', 20, 'ipv6');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');

export function publicAddress(address: string) {
  switch (isIP(address)) {
    case 4:
      return !special.check(address);
    case 6:
      return globalIPv6.check(address, 'ipv6') && !special.check(address, 'ipv6');
    default:
      return false;
  }
}

export function networkTarget(url: URL) {
  if (url.username || url.password || [...url.searchParams.keys()].some(credentialField))
    return 'credential';
  return hostVisibility(url);
}

export function hostVisibility(url: URL) {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$|\.$/g, '');
  if (isIP(hostname)) return publicAddress(hostname) ? 'public' : 'private';
  if (
    !hostname.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(hostname)
  )
    return 'private';
  return 'public';
}

const uploadOptions = new Set([
  '--data',
  '--data-ascii',
  '--data-binary',
  '--data-raw',
  '--data-urlencode',
  '--form',
  '--form-string',
  '--json',
  '--upload-file',
  '--post-data',
  '--post-file',
  '--body-data',
  '--body-file',
  '--ftp-create-dirs',
  '--mail-from',
  '--mail-rcpt',
  '-body',
  '-form',
  '-infile',
]);

const credentialOptions = new Set([
  '--user',
  '--proxy-user',
  '--cookie',
  '--cookie-jar',
  '--cookies',
  '--load-cookies',
  '--save-cookies',
  '--netrc',
  '--netrc-file',
  '--netrc-optional',
  '--oauth2-bearer',
  '--key',
  '--pass',
  '--cert',
  '--cert-type',
  '--header',
  '--proxy-header',
  '--config',
  '--http-user',
  '--http-password',
  '-credential',
  '-usedefaultcredentials',
  '-authentication',
  '-token',
  '-headers',
  '-websession',
]);

const clients = new Set([
  'curl',
  'wget',
  'http',
  'https',
  'httpie',
  'invoke-webrequest',
  'invoke-restmethod',
  'iwr',
  'irm',
  'start-bitstransfer',
]);

const remoteAccess = new Set([
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'ftp',
  'telnet',
  'nc',
  'ncat',
  'netcat',
  'socat',
  'invoke-command',
  'enter-pssession',
  'new-pssession',
]);

const valueOptions = new Set([
  '-o',
  '--output',
  '--output-dir',
  '--output-document',
  '--max-time',
  '--connect-timeout',
  '--retry',
  '--retry-delay',
  '--limit-rate',
  '--max-redirs',
  '--user-agent',
  '-outfile',
  '-timeoutsec',
  '-useragent',
]);

const methodOptions = new Set(['--request', '--method', '-method']);
const methodReads = new Set(['GET', 'HEAD', 'OPTIONS']);

export function commandNetworkRisk(program: string, args: readonly string[]) {
  const name = program.toLowerCase();
  if (remoteAccess.has(name)) return 'remote';
  const client = clients.has(name);
  let transfer = false;
  let local = false;
  let destination = false;
  for (const [index, token] of args.entries()) {
    const equal = token.indexOf('=');
    const flag = (equal < 0 ? token : token.slice(0, equal)).toLowerCase();
    const value = equal < 0 ? args[index + 1] : token.slice(equal + 1);
    if (client) {
      if (credentialOptions.has(flag)) return 'credential';
      if (uploadOptions.has(flag)) transfer = true;
      if (methodOptions.has(flag) && !methodReads.has(value?.toUpperCase() ?? '')) transfer = true;
      if (name === 'curl' && /^-[^-]/.test(token)) {
        if (/^-[a-zA-Z]*[uUbcHK]/.test(token)) return 'credential';
        if (/^-[a-zA-Z]*[dFT]/.test(token)) transfer = true;
        const method = /^-[a-zA-Z]*X(.*)$/.exec(token);
        if (method && !methodReads.has((method[1] || args[index + 1] || '').toUpperCase()))
          transfer = true;
      }
      if (
        [
          '--connect-to',
          '--resolve',
          '--unix-socket',
          '--abstract-unix-socket',
          '--proxy',
          '--preproxy',
        ].includes(flag)
      )
        local = true;
    }
    const previous = args[index - 1];
    if (
      client &&
      previous &&
      (methodOptions.has(previous.toLowerCase()) ||
        previous === '-X' ||
        (valueOptions.has(previous.toLowerCase()) && previous !== '-O'))
    )
      continue;
    const literal = token.match(/(?:^|=)((?:https?|ftp|file|gopher):\/\/\S+)/i)?.[1];
    const target =
      literal ??
      (client && !token.startsWith('-') && /^[\w.[\]:-]+(?:\/.*)?$/.test(token)
        ? 'http://' + token
        : undefined);
    if (!target) continue;
    const url = URL.parse(target);
    if (!url) continue;
    destination = true;
    if (!['https:', 'http:'].includes(url.protocol)) return 'remote';
    const risk = networkTarget(url);
    if (risk === 'credential') return risk;
    if (risk === 'private') local = true;
  }
  if (transfer) return 'upload';
  if (local) return 'private';
  if (client || destination) return 'lookup';
}
