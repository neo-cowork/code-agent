export function seedSession(key: string | undefined, endpoint = 'wss://openspeech.bytedance.com/api/v3/realtime') {
  const url = new URL(endpoint);
  url.searchParams.set('model', 'Seed-Realtime-1.0');
  return { url, key, headers: { 'X-Api-Key': key ?? '' }, interval: 500 };
}

export function minuteCost(ms: number, video: boolean) {
  return { usage: { ms, video: Number(video) }, cny: ms / 60000 * (video ? 0.4 : 0.2) };
}
