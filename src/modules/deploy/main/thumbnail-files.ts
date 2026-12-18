import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../../core/ports';
import type { DeployedSite } from '../contract';

export function thumbnailAddress(site: DeployedSite) {
  if (site.customDomain) return `https://${site.customDomain}`;
  const kind = site.lastState.access?.kind;
  return kind === 'preview' || kind === 'restricted' ? null : site.url;
}

function directory() {
  return join(hostPorts().paths.userData(), 'site-thumbnails');
}

export function thumbnailName(site: DeployedSite, address: string) {
  const key = createHash('sha256')
    .update(`v2\n${address}\n${site.lastState.deployedAt}`)
    .digest('hex')
    .slice(0, 16);
  return `${site.id}-${key}.jpg`;
}

export async function readThumbnail(name: string) {
  try {
    return await readFile(join(directory(), name));
  } catch {
    return null;
  }
}

async function siteFiles(id: string) {
  try {
    return (await readdir(directory())).filter((name) => name.startsWith(`${id}-`));
  } catch {
    return [];
  }
}

export async function writeThumbnail(id: string, name: string, image: Uint8Array) {
  await mkdir(directory(), { recursive: true });
  await writeFile(join(directory(), name), image);
  for (const old of await siteFiles(id))
    if (old !== name) await rm(join(directory(), old), { force: true });
}

export async function forgetThumbnails(id: string) {
  for (const name of await siteFiles(id)) await rm(join(directory(), name), { force: true });
}
