export function seedSession(key: string | undefined, endpoint = 'wss://openspeech.bytedance.com/api/v3/realtime') {
  const url = new URL(endpoint);
  url.searchParams.set('model', 'Seed-Realtime-1.0');
  return { url, key, headers: { 'X-Api-Key': key ?? '' }, interval: 500 };
}

// session.create comes first. session.update before it is answered with "no session active".
export function seedCreate(instructions: string, video: boolean, tools?: object[]) {
  return {
    session: {
      model: '1.3.0.0', instructions, tools,
      audio: {
        input: { format: { type: 'pcm', rate: 16000 } },
        output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: 'zh_female_vv_uranus_bigtts' },
      },
    },
    // The reference page lists video under session, where it is ignored and the model
    // reports it cannot see. The vendor demos put it here.
    ...(video ? { extension: { video: { frame_format: 'JPEG', frame_rate: 2 } } } : {}),
  };
}

export function minuteCost(ms: number, video: boolean) {
  return { usage: { ms, video: Number(video) }, cny: ms / 60000 * (video ? 0.4 : 0.2) };
}
