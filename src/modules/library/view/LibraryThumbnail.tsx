import { useState } from 'react';
import { FileThumbnail } from '../../document/view';
import { FileIcon } from '../../../ui/FileIcon';
import { libraryPreviewUrl, type LibraryItem } from '../contract';
import { libraryKindOf } from './library-filter';

export function LibraryThumbnail({ item, preview }: { item: LibraryItem; preview?: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = libraryPreviewUrl(item);
  const fallback = (
    <span className="flex size-full items-center justify-center">
      <FileIcon className={preview ? 'size-8' : 'size-5'} path={item.name} />
    </span>
  );
  if (libraryKindOf(item.name) === 'image' && !failed)
    return (
      <span className="flex size-full flex-col overflow-hidden">
        <img
          alt=""
          className={preview ? 'my-auto h-auto w-full shrink-0' : 'size-full object-cover'}
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFailed(true)}
          src={url}
        />
      </span>
    );
  if (!preview || failed) return fallback;
  return (
    <span className="flex size-full items-center justify-center p-3">
      <FileThumbnail fallback={fallback} name={item.name} size={item.size} url={url} />
    </span>
  );
}
