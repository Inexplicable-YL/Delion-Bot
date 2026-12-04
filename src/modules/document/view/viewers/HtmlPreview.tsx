import { useQuery } from '@tanstack/react-query';
import { Card } from '../../../../ui/Card';
import { FrameView } from '../../../../ui/FrameView';
import { useRootFontSize } from '../../../../ui/root-font-size';
import { sanitizeHtml, sanitizeHtmlWithAssets } from '../render/sanitize-html';
import { useDocumentHost } from '../tab/DocumentHost';

export function HtmlPreview({
  entryId,
  title,
  text,
  bottomInset,
  initialScroll,
  onScroll,
}: {
  entryId: string;
  title: string;
  text: string;
  bottomInset: number;
  initialScroll: () => number;
  onScroll: (top: number) => void;
}) {
  const { readHtmlAsset, openLink } = useDocumentHost();
  const rootSize = useRootFontSize();
  const { data } = useQuery({
    queryKey: ['preview', 'html', entryId, text, rootSize],
    networkMode: 'always',
    queryFn: () =>
      readHtmlAsset
        ? sanitizeHtmlWithAssets(text, rootSize, (path) => readHtmlAsset(entryId, path))
        : sanitizeHtml(text, '', rootSize, 'auto'),
    gcTime: 0,
  });

  return (
    <Card className="min-h-0 flex-1">
      <FrameView
        title={title}
        html={data}
        scrollEndInset={bottomInset}
        initialScroll={initialScroll}
        onScroll={onScroll}
        onLink={openLink}
      />
    </Card>
  );
}
