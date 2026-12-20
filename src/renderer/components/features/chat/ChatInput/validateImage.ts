// FileReader produces base64. Inspect only the prefix, then decode the exact
// bytes that will become the attachment, without reading the file twice.
export async function validateImage(data: string): Promise<boolean> {
  const start = data.indexOf(',') + 1;
  const header = atob(data.slice(start, start + 4096));
  const raster = header.startsWith('\x89PNG\r\n\x1a\n')
    || header.startsWith('\xff\xd8\xff')
    || header.startsWith('GIF8')
    || (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP')
    || header.startsWith('BM');

  if (raster) {
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
      image.src = data;
    });
  }

  // Browser codec support varies for these containers.
  if (header.slice(4, 8) === 'ftyp') {
    const size = new DataView(Uint8Array.from(header.slice(0, 4), c => c.charCodeAt(0)).buffer).getUint32(0);
    for (let offset = 8; offset + 4 <= Math.min(size, header.length); offset += 4) {
      if (offset === 12) continue; // minor version
      if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|avif|avis)$/.test(header.slice(offset, offset + 4))) return true;
    }
    return false;
  }
  return header.startsWith('II*\0') || header.startsWith('MM\0*') || /<svg(?:\s|\/?>)/i.test(header);
}
