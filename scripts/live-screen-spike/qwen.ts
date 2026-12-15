import { qwen } from './ledger';

export function qwenSession(endpoint = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime') {
  const url = new URL(endpoint);
  url.searchParams.set('model', 'qwen3.5-omni-flash-realtime');
  const key = process.env.DASHSCOPE_API_KEY;
  return { url, key, headers: { Authorization: 'Bearer ' + key }, interval: 1000 };
}

type Details = { audio_tokens?: number; text_tokens?: number; image_tokens?: number };
type Tokens = { input_tokens_details?: Details; output_tokens_details?: Details; input_tokens?: number; output_tokens?: number };

export function tokenCost(tokens: Tokens) {
  const i = tokens.input_tokens_details;
  const o = tokens.output_tokens_details;
  const audioIn = i?.audio_tokens ?? 0;
  const audioOut = o?.audio_tokens ?? 0;
  const visualAndText = tokens.input_tokens === undefined
    ? (i?.text_tokens ?? 0) + (i?.image_tokens ?? 0) : tokens.input_tokens - audioIn;
  const textOut = tokens.output_tokens === undefined ? o?.text_tokens ?? 0 : tokens.output_tokens - audioOut;
  const usage = { audioIn, audioOut, visualAndText, textOut };
  if (!i || !o || !Object.values(usage).every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const cny = qwen(audioIn, visualAndText, audioOut, textOut);
  if (cny > 0) return { usage, cny };
}
