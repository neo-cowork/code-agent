import { readFileSync } from 'node:fs';

interface RelayModel {
  id: string;
  architecture: { output_modalities: string[] };
}

const routers = ['openrouter/auto', 'openrouter/auto-code', 'openrouter/auto-beta'];
const qwen = 'qwen/qwen3.8-omni-flash';

function syntheticCatalog(): RelayModel[] {
  const row = (id: string, ...outputs: string[]) => ({ id, architecture: { output_modalities: outputs } });
  const chat = [
    qwen, 'google/gemini-3.1-flash-lite', 'openai/gpt-5.4:free',
    'bytedance-seed/seed-2-1-turbo', 'bytedance-seed/seed-2.0-lite', 'bytedance-seed/seed-2.0-mini',
    ...Array.from({ length: 25 }, (_, i) => 'z-ai/glm-test-' + i),
    ...['z-ai', 'openai', 'google', 'deepseek', 'moonshotai', 'x-ai', 'anthropic', 'other']
      .map(vendor => '~' + vendor + '/latest'),
  ];
  while (chat.length < 468) chat.push('example/chat-' + chat.length);
  return [
    ...chat.map(id => row(id, 'text')),
    ...routers.map(id => row(id, 'text', 'image')),
    ...['google/lyria-4', 'google/lyria-3-pro-preview'].map(id => row(id, 'audio')),
    ...['google/gemini-omni-1.1-flash', 'google/gemini-omni-1.2-flash'].map(id => row(id, 'text', 'video')),
    ...['google/gemini-nano-banana-3', 'google/gemini-3.1-flash-lite-image', 'openai/gpt-5.4-image-2',
      '~google/gemini-nano-banana-3', 'example/demo-image']
      .flatMap(id => ['', ':batch', ':tee'].map(suffix => row(id + suffix, 'image'))),
  ];
}

export function relayScaleFixture() {
  const path = process.env.OPENROUTER_RAW_CATALOG;
  const raw = path ? JSON.parse(readFileSync(path, 'utf8')) : syntheticCatalog();
  const data: RelayModel[] = Array.isArray(raw) ? raw : raw.data;
  const text = data.filter(model => model.architecture.output_modalities.join() === 'text').map(m => m.id);
  const selectable = [...new Set([...text, ...routers, qwen])];
  return { data, text, selectable, path, source: path ? 'external' : 'synthetic' };
}
