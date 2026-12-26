// English-UI GPT-1 / NanoGPT teaching copy and samples: zero CJK in English dictionaries
// and samples; English tokenizer splits default input into whole words with matching printed IDs,
// and every English chat suggestion matches its own reply instead of the fallback.
import { describe, it, expect } from 'vitest';
import { labGpt1En } from '../../../src/renderer/i18n/labGpt1';
import { labNanogptEn } from '../../../src/renderer/i18n/labNanogpt';
import { labSamplesEn } from '../../../src/renderer/i18n/labSamples';

const CJK = /[\u3040-\u30ff\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;

function walk(node: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof node === 'string') {
    out.push([path, node]);
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${path}[${i}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, out);
  }
}

function strings(root: unknown, name: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  walk(root, name, out);
  return out;
}

const ALLOW: Record<string, string> = {};

function tokenizeWithVocab(text: string, vocab: Record<string, number>): Array<{ token: string; id: number; known: boolean }> {
  const result: Array<{ token: string; id: number; known: boolean }> = [];
  const maxLen = Math.max(1, ...Object.keys(vocab).map((k) => k.length));
  let remaining = text;
  while (remaining.length > 0) {
    let matched = false;
    for (let len = Math.min(maxLen, remaining.length); len >= 1; len--) {
      const sub = remaining.slice(0, len);
      if (Object.prototype.hasOwnProperty.call(vocab, sub)) {
        result.push({ token: sub, id: vocab[sub], known: true });
        remaining = remaining.slice(len);
        matched = true;
        break;
      }
    }
    if (!matched) {
      result.push({ token: remaining[0], id: -1, known: false });
      remaining = remaining.slice(1);
    }
  }
  return result;
}

describe('English lab teaching copy (GPT-1 / NanoGPT)', () => {
  const all = [
    ...strings(labGpt1En, 'labGpt1En'),
    ...strings(labNanogptEn, 'labNanogptEn'),
    ...strings(labSamplesEn, 'labSamplesEn'),
  ];
  const cjk = all.filter(([, v]) => CJK.test(v));
  const isGlossaryZh = ([p]: [string, string]) => /\.terms\[\d+\]\.zh$/.test(p);

  it('glossary terms carry no Chinese name', () => {
    const zhs = all.filter(isGlossaryZh);
    expect(zhs.length).toBeGreaterThan(20);
    expect(zhs.filter(([, v]) => v !== '')).toEqual([]);
  });

  it('every English lab string and sample has zero CJK', () => {
    const paths = cjk.map(([p]) => p);
    expect(paths.filter((p) => !(p in ALLOW))).toEqual([]);
    expect(Object.keys(ALLOW).filter((p) => !paths.includes(p))).toEqual([]);
  });

  it('English GPT-1 and nanoGPT copy never refers to Chinese text', () => {
    const labCopy = [
      ...strings(labGpt1En, 'labGpt1En'),
      ...strings(labNanogptEn, 'labNanogptEn'),
    ];
    const hits = labCopy.filter(([, v]) => /\bChinese\b/i.test(v));
    expect(hits).toEqual([]);
  });

  it('tokenizer helper ignores inherited Object.prototype keys like __proto__ and toString', () => {
    const { vocab } = labSamplesEn.labSamples.gpt1.tokenizer;
    for (const key of ['__proto__', 'constructor', 'toString']) {
      const tokens = tokenizeWithVocab(key, vocab);
      expect(tokens.every((t) => typeof t.id === 'number')).toBe(true);
      expect(tokens.some((t) => t.token === key && t.known)).toBe(false);
    }
  });

  it('English GPT-1 tokenizer splits default input into whole words with no unknown tokens and printed IDs match', () => {
    const { defaultInput, vocab } = labSamplesEn.labSamples.gpt1.tokenizer;
    const tokens = tokenizeWithVocab(defaultInput, vocab);

    expect(tokens.every((t) => t.known)).toBe(true);
    const words = tokens.map((t) => t.token).filter((t) => /^[A-Za-z]+$/.test(t));
    expect(words).toEqual(['Hello', 'how', 'is', 'the', 'weather', 'today']);

    const tk = labGpt1En.labGpt1.tokenizerStage;
    expect(tk.demoStep1Example).toBe(`"${defaultInput}"`);
    expect(tk.demoStep2Example).toBe(`[${tokens.map((t) => t.id).join(', ')}]`);

    const encodeSource = tk.encodeExampleFrom.replace(/^"|"$/g, '');
    const encodeTokens = tokenizeWithVocab(encodeSource, vocab);
    expect(encodeTokens.every((t) => t.known)).toBe(true);
    expect(tk.encodeExampleTo).toBe(`[${encodeTokens.map((t) => t.id).join(', ')}]`);
    expect(tk.decodeExampleFrom).toBe(tk.encodeExampleTo);
    expect(tk.decodeExampleTo).toBe(tk.encodeExampleFrom);
  });

  it('every English GPT-1 chat suggestion matches its own response rather than fallback', () => {
    const { suggestions, responses, defaults } = labSamplesEn.labSamples.gpt1.inference;
    expect(suggestions.length).toBe(3);
    for (const suggestion of suggestions) {
      const normalized = suggestion.toLowerCase().trim();
      const matchedEntry = Object.entries(responses).find(
        ([key]) => normalized.includes(key) || key.includes(normalized),
      );
      expect(matchedEntry, `Suggestion "${suggestion}" must match a response key`).toBeDefined();
      const reply = matchedEntry![1][0];
      expect(defaults).not.toContain(reply);
      expect(CJK.test(reply)).toBe(false);
    }
  });

  it('English nanoGPT Shakespeare preview uses real opening lines and official char IDs', () => {
    const dp = labSamplesEn.labSamples.nanogpt.dataPreparation;
    expect(dp.shakespearePreview).toContain('First Citizen:');
    expect(dp.tokenizedPreview).toEqual([
      { char: 'F', id: 18 },
      { char: 'i', id: 47 },
      { char: 'r', id: 56 },
      { char: 's', id: 57 },
      { char: 't', id: 58 },
      { char: ':', id: 10 },
      { char: '\n', id: 0 },
    ]);
  });

  it('English nanoGPT tokenizer comparison counts match its sample tokens', () => {
    const sample = labSamplesEn.labSamples.nanogpt.tokenizer;
    const copy = labNanogptEn.labNanogpt.tokenizer;
    expect(Number(copy.charSeqLength)).toBe(sample.charTokens.length);
    expect(Number(copy.bpeSeqLength)).toBe(sample.bpeTokens.length);
    expect(sample.charTokens.map((t) => t.text).join('')).toBe(sample.sampleText);
    expect(sample.bpeTokens.map((t) => t.text).join('')).toBe(sample.sampleText);
  });
});
