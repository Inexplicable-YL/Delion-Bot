import { BrowserWindow, session } from 'electron';
import type { DeployedSite } from '../contract';
import { readThumbnail, thumbnailAddress, thumbnailName, writeThumbnail } from './thumbnail-files';

const PARTITION = 'deploy-site-thumbnail';
const VIEWPORT = { width: 1280, height: 800 };
const LOAD_LIMIT_MS = 20_000;
const SETTLE_MS = 1_500;
const RETRY_AFTER_MS = 2 * 60_000;

const failedAt = new Map<string, number>();
const running = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
let prepared = false;

function browsingSession() {
  const browsing = session.fromPartition(PARTITION);
  if (prepared) return browsing;
  prepared = true;
  browsing.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browsing.setPermissionCheckHandler(() => false);
  browsing.on('will-download', (event) => event.preventDefault());
  browsing.webRequest.onBeforeRequest((request, respond) =>
    respond({ cancel: !/^(?:https?|data|blob):/i.test(request.url) }),
  );
  return browsing;
}

function enqueue<T>(task: () => Promise<T>) {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

async function capture(address: string): Promise<Uint8Array | null> {
  const browsing = browsingSession();
  const window = new BrowserWindow({
    ...VIEWPORT,
    show: false,
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let status = 0;
  contents.on('did-navigate', (_event, _url, code) => {
    status = code;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loading = contents.loadURL(address);
    loading.catch(() => undefined);
    await Promise.race([
      loading,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), LOAD_LIMIT_MS);
      }),
    ]);
    if (status < 200 || status >= 400) return null;
    await contents.insertCSS('* { scrollbar-width: none !important; }', { cssOrigin: 'user' });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const image = await contents.capturePage();
    if (image.isEmpty()) return null;
    return image.resize({ width: 640, quality: 'good' }).toJPEG(80);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    window.destroy();
    await browsing.clearStorageData().catch(() => undefined);
  }
}

const dataUrl = (image: Uint8Array) =>
  `data:image/jpeg;base64,${Buffer.from(image).toString('base64')}`;

export function siteThumbnail(site: DeployedSite): Promise<string | null> {
  const address = thumbnailAddress(site);
  if (!address) return Promise.resolve(null);
  const name = thumbnailName(site, address);
  const pending = running.get(name);
  if (pending) return pending;
  const job = (async () => {
    const saved = await readThumbnail(name);
    if (saved) return dataUrl(saved);
    if (site.unpublishedAt) return null;
    const failed = failedAt.get(name);
    if (failed && Date.now() - failed < RETRY_AFTER_MS) return null;
    const image = await enqueue(() => capture(address));
    if (!image) {
      failedAt.set(name, Date.now());
      return null;
    }
    failedAt.delete(name);
    await writeThumbnail(site.id, name, image);
    return dataUrl(image);
  })().finally(() => running.delete(name));
  running.set(name, job);
  return job;
}
