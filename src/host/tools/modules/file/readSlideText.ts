import type { FileHandle } from 'node:fs/promises';
import { TURN_OUTCOME } from '../../../../shared/constants/agent';
import { computeContentDigest } from '../../fileReadTracker';

// Return just text runs in numbered slide parts. Do not grant text-edit evidence
// for a binary file or load linked resources, speaker notes or embedded objects.
// Reading the file may fail and throws. A file that is not a readable deck gives undefined.
// Direct reads and program pages both number these lines, so they cannot drift apart.
export async function readSlideText(handle: FileHandle): Promise<{ lines: string[]; digest: string } | undefined> {
  const budget = TURN_OUTCOME.MAX_DELIVERABLE_PLACEHOLDER_SCAN_BYTES;
  const stat = await handle.stat();
  if (!stat.isFile() || !stat.size || stat.size > budget) return;
  const bytes = await handle.readFile();
  const lines = await slideLines(bytes, budget).catch(() => undefined);
  return lines?.length ? { lines, digest: computeContentDigest(bytes) } : undefined;
}

async function slideLines(bytes: Buffer, budget: number): Promise<string[] | undefined> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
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
  return lines;
}
