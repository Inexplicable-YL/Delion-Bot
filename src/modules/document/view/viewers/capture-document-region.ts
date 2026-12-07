export interface DocumentRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export async function captureDocumentRegion(
  page: HTMLElement,
  region: DocumentRegion,
): Promise<Uint8Array<ArrayBuffer>> {
  const bounds = page.getBoundingClientRect();
  const scaleX = page.offsetWidth / bounds.width;
  const scaleY = page.offsetHeight / bounds.height;
  const computed = getComputedStyle(page);
  const { domToBlob } = await import('modern-screenshot');
  const blob = await domToBlob(page, {
    width: region.width * scaleX,
    height: region.height * scaleY,
    scale: window.devicePixelRatio,
    style: {
      width: computed.width,
      height: computed.height,
      position: 'relative',
      left: '0',
      top: '0',
      right: 'auto',
      bottom: 'auto',
      margin: '0',
      zoom: '1',
      transformOrigin: 'top left',
      transform: `translate(${-(region.x - bounds.left) * scaleX}px, ${-(region.y - bounds.top) * scaleY}px)`,
    },
  });
  return new Uint8Array(await blob.arrayBuffer());
}
