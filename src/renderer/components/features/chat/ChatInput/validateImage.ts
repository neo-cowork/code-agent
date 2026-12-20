// File extensions and image MIME subtypes covered by the checks below.
const checkedFormats = new Set([
  'png', 'x-png', 'apng', 'jpg', 'jpeg', 'pjpeg', 'jfif', 'gif', 'webp', 'bmp', 'x-ms-bmp',
  'ico', 'cur', 'x-icon', 'vnd.microsoft.icon', 'svg', 'svg+xml', 'heic', 'heif', 'avif',
  'tif', 'tiff', 'psd', 'psb', 'vnd.adobe.photoshop', 'jxl',
]);

// FileReader produces base64. Inspect the prefix, then decode the exact
// bytes that will become the attachment, without reading the file twice.
export async function validateImage(file: File, data: string): Promise<boolean> {
  if (!file.size) return false;

  // getFileCategory accepts every image/*, including camera RAW formats.
  // Only diagnose corruption for formats we can check. Either the extension
  // or the MIME is sufficient to require validation, even if the other is wrong.
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  const subtype = file.type.toLowerCase().split(';')[0].slice('image/'.length);
  if (!checkedFormats.has(extension) && !checkedFormats.has(subtype)) return true;

  const start = data.indexOf(',') + 1;
  const header = atob(data.slice(start, start + 4096));
  const raster = header.startsWith('\x89PNG\r\n\x1a\n')
    || header.startsWith('\xff\xd8\xff')
    || header.startsWith('GIF8')
    || (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP')
    || header.startsWith('BM')
    || header.startsWith('\0\0\x01\0') || header.startsWith('\0\0\x02\0'); // ICO / CUR

  // A tag in prose is not an SVG. Check SVG candidates with the browser's
  // XML image decoder, including files with long comments before the root.
  const svg = data.startsWith('data:image/svg+xml;')
    && /<svg(?:\s|\/?>)/.test(atob(data.slice(start)));

  if (raster || svg) {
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
  return header.startsWith('II*\0') || header.startsWith('MM\0*')
    || header.startsWith('8BPS\0\x01') || header.startsWith('8BPS\0\x02') // PSD / PSB
    || header.startsWith('\xff\x0a') || header.startsWith('\0\0\0\x0cJXL \r\n\x87\n');
}
