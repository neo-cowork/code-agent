import sharp from 'sharp';
import { expect } from 'vitest';

export function transparentLogo() {
  const mark = Buffer.from(`<svg width="240" height="90">
    <text x="10" y="35" font-size="24" fill="black">MAPLE BAKERY</text>
    <rect x="10" y="50" width="220" height="20" fill="black"/>
  </svg>`);
  return sharp({ create: { width: 240, height: 90, channels: 4, background: 'transparent' } })
    .composite([{ input: mark }]).png().toBuffer();
}

export async function expectWhiteLogo(base64: string) {
  const image = sharp(Buffer.from(base64, 'base64'));
  expect((await image.metadata()).hasAlpha).toBe(false);
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) => {
    const offset = (y * info.width + x) * info.channels;
    return [...data.subarray(offset, offset + 3)];
  };
  expect(pixel(0, 0)).toEqual([255, 255, 255]);
  expect(pixel(30, 60)).toEqual([0, 0, 0]);
  expect(data.subarray(0, info.width * 40 * info.channels)).toContain(0);
}

export async function expectWhiteRequest(body: string) {
  const messages: { content: string | { image_url?: { url: string } }[] }[] = JSON.parse(body).messages;
  const url = messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    .find(part => part.image_url)?.image_url?.url;
  expect(url).toMatch(/^data:image\/png;base64,/);
  await expectWhiteLogo(url!.split(',')[1]);
}
