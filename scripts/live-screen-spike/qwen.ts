import { qwen } from './ledger';

export function qwenSession(key: string | undefined, endpoint = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime') {
  const url = new URL(endpoint);
  url.searchParams.set('model', 'qwen3.5-omni-flash-realtime');
  return { url, key, headers: { Authorization: 'Bearer ' + key }, interval: 1000 };
}

type Details = { audio_tokens?: number; text_tokens?: number; image_tokens?: number };
type Tokens = { input_tokens_details?: Details; output_tokens_details?: Details; input_tokens?: number; output_tokens?: number };

export function tokenCost(tokens: Tokens) {
  const input = tokens.input_tokens;
  const output = tokens.output_tokens;
  const i = tokens.input_tokens_details;
  const o = tokens.output_tokens_details;
  if (![input, output, i?.audio_tokens, i?.text_tokens, i?.image_tokens, o?.audio_tokens, o?.text_tokens]
    .every(n => n === undefined || Number.isSafeInteger(n) && n >= 0) || input === undefined || output === undefined) return;
  const knownTextIn = i?.text_tokens ?? 0;
  const knownImageIn = i?.image_tokens ?? 0;
  const knownTextOut = o?.text_tokens ?? 0;
  if (knownTextIn + knownImageIn > input || knownTextOut > output) return;
  const explicitAudioIn = i?.audio_tokens;
  const explicitAudioOut = o?.audio_tokens;
  if (explicitAudioIn !== undefined && explicitAudioIn + knownTextIn + knownImageIn > input
    || explicitAudioOut !== undefined && explicitAudioOut + knownTextOut > output) return;
  const audioIn = explicitAudioIn ?? input - knownTextIn - knownImageIn;
  const audioOut = explicitAudioOut ?? output - knownTextOut;
  const visualAndText = input - audioIn;
  const textOut = output - audioOut;
  const usage = { audioIn, audioOut, visualAndText, textOut };
  if (!Object.values(usage).every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const cny = qwen(audioIn, visualAndText, audioOut, textOut);
  if (cny > 0) return { usage, cny };
}
