import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hostPorts } from '../../ports';

function chatPathPattern(spaces = false): RegExp {
  const storage = hostPorts().paths.storage();
  let canonical: string;
  try {
    canonical = realpathSync(storage);
  } catch {
    canonical = storage;
  }
  const roots = [
    ...new Set(
      [storage, canonical].flatMap((root) => [
        root,
        pathToFileURL(root).href.replace(/^file:\/{2,3}/, ''),
      ]),
    ),
  ].map((root) =>
    root
      .split(/[\\/]+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\\\/]+'),
  );
  return new RegExp(
    `(?:file:/{2,3})?(?:${roots.join('|')})[\\\\/]+(chat-sessions|chat-share)[\\\\/]+([0-9a-f-]{36})((?:[\\\\/](?:\\([^()\\r\\n]*\\)|[^${spaces ? '\\r\\n' : '\\s'}"'<>()\\[\\]\`|])*)?)`,
    process.platform === 'win32' ? 'gi' : 'g',
  );
}

export function rebaseChatText(text: string, sourceId: string, targetId: string): string {
  return text.replace(
    chatPathPattern(true),
    (match, directory: string, session: string, rest: string) => {
      if (session.toLowerCase() !== sourceId.toLowerCase()) return match;
      const ends = [rest.length, ...[...rest.matchAll(/\s/g)].map(({ index }) => index)].sort(
        (a, b) => b - a,
      );
      for (const end of ends) {
        const raw = rest.slice(0, end).replaceAll('\\', '/').replace(/\/+$/, '');
        let suffix = raw;
        if (match.startsWith('file:')) {
          try {
            suffix = decodeURIComponent(raw);
          } catch {
            continue;
          }
        }
        const target = join(hostPorts().paths.storage(), directory, targetId, suffix);
        if (existsSync(target)) return match.replace(session, targetId);
      }
      return match;
    },
  );
}

export function foreignChatPath(text: string, ownerId: string): boolean {
  return [...text.matchAll(chatPathPattern())].some(
    ([, , session]) => session!.toLowerCase() !== ownerId.toLowerCase(),
  );
}
