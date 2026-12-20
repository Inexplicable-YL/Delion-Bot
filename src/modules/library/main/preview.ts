import { t as i18nT } from '../../../core/protocol/i18n';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { imageMimeOf } from '../../../core/protocol/files';
import { previewFileResponse } from '../../workspace';
import { isLibraryPath } from './items';

export async function libraryPreviewResponse(request: Request, url: URL): Promise<Response> {
  const path = decodeURIComponent(url.pathname.slice(1));
  if (!isLibraryPath(path)) throw new Error(i18nT('library.the_data_does_not'));
  const mime = imageMimeOf(path);
  if (!mime) return previewFileResponse(path, request);
  const { size } = await stat(path);
  const body =
    request.method === 'HEAD' || size === 0
      ? null
      : (Readable.toWeb(createReadStream(path)) as never);
  return new Response(body, {
    headers: {
      'content-type': mime,
      'content-length': String(size),
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  });
}
