import { open } from 'node:fs/promises';
import { TURN_OUTCOME } from '../../../../shared/constants/agent';

// Return just text runs in numbered slide parts. Do not grant text-edit evidence
// for a binary file or load linked resources, speaker notes or embedded objects.
export async function readSlideText(path: string): Promise<string[] | undefined> {
  const budget = TURN_OUTCOME.MAX_DELIVERABLE_PLACEHOLDER_SCAN_BYTES;
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > budget) return;
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await handle.readFile());
    if (!zip.file('ppt/presentation.xml')) return;
    const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
    const number = (name: string) => Number(name.match(/\d+/)?.[0]);
    const lines: string[] = [];
    let remaining = budget;
    for (const slide of slides.sort((a, b) => number(a.name) - number(b.name))) {
      const chunks: Buffer[] = [];
      const complete = await new Promise<boolean>((resolve, reject) => {
        const stream = slide.nodeStream();
        stream.on('data', (chunk: Buffer) => {
          remaining -= chunk.length;
          if (remaining < 0) {
            stream.pause();
            resolve(false);
          } else {
            chunks.push(chunk);
          }
        });
        stream.on('error', reject);
        stream.on('end', () => resolve(true));
        stream.resume();
      });
      if (!complete) return;
      const xml = Buffer.concat(chunks).toString('utf8');
      const parts = Array.from(xml.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g), match =>
        match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));
      if (parts.length) lines.push(slide.name, ...parts);
    }
    return lines.length ? lines : undefined;
  } finally {
    await handle.close();
  }
}
