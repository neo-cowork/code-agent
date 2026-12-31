// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import JSZip from 'jszip';
import fs from 'node:fs/promises';
import os from 'node:os';
import path, { posix } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '@shared/ipc';
import { handleExportCanvasPptx } from '../../src/host/ipc/workspaceSlidesExport';
import { imagesToPptx } from '../../src/host/services/design/pptxExport';
import { loadCanvasDoc, saveCanvasDoc } from '../../src/renderer/components/design/designCanvasPersistence';
import { useDesignCanvasStore as store } from '../../src/renderer/components/design/designCanvasStore';
import { emptyCanvasDoc } from '../../src/renderer/components/design/designCanvasTypes';
import { useDesignCanvasExports } from '../../src/renderer/components/design/useDesignCanvasExports';

const pkg = 'http://schemas.openxmlformats.org/package/2006/';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const mime = 'application/vnd.openxmlformats-officedocument.presentationml.';
const frame = ['12192000', '6858000'];

function part(zip: JSZip, name: string) {
  const file = zip.file(name);
  if (!file) throw new Error('missing part: ' + name);
  return file;
}

async function xml(zip: JSZip, name: string, ns: string, tag: string) {
  const doc = new DOMParser().parseFromString(await part(zip, name).async('string'), 'application/xml');
  expect(doc.getElementsByTagNameNS('*', 'parsererror'), name).toHaveLength(0);
  const root = doc.documentElement;
  expect([root.namespaceURI, root.localName], name).toEqual([ns, tag]);
  return root;
}

function children(parent: Element, ns: string, tag: string) {
  return Array.from(parent.children).filter(el => el.namespaceURI === ns && el.localName === tag);
}

function one(parent: Element, ns: string, tag: string) {
  const matches = children(parent, ns, tag);
  expect(matches, tag).toHaveLength(1);
  return matches[0];
}

function attr(el: Element, key: string, ns: string | null = null) {
  const value = el.getAttributeNS(ns, key);
  if (!value?.trim()) throw new Error('missing ' + key + ' on ' + el.localName);
  return value;
}

function contentType(types: Element, name: string, expected: string) {
  const overrides = children(types, pkg + 'content-types', 'Override')
    .filter(el => attr(el, 'PartName') === '/' + name);
  const entries = overrides.length ? overrides : children(types, pkg + 'content-types', 'Default')
    .filter(el => attr(el, 'Extension').toLowerCase() === name.split('.').pop()?.toLowerCase());
  expect(entries, name).toHaveLength(1);
  expect(attr(entries[0], 'ContentType'), name).toBe(expected);
}

async function relationships(zip: JSZip, types: Element, owner: string) {
  const file = posix.join(posix.dirname(owner), '_rels', posix.basename(owner) + '.rels');
  contentType(types, file, 'application/vnd.openxmlformats-package.relationships+xml');
  const root = await xml(zip, file, pkg + 'relationships', 'Relationships');
  const entries = children(root, pkg + 'relationships', 'Relationship');
  expect(new Set(entries.map(el => attr(el, 'Id'))).size, file).toBe(entries.length);

  return (kind: string, type: string, id?: string) => {
    const matches = entries.filter(el => id ? attr(el, 'Id') === id : attr(el, 'Type') === rel + '/' + kind);
    expect(matches, file + ' ' + kind).toHaveLength(1);
    const edge = matches[0];
    expect(attr(edge, 'Type')).toBe(rel + '/' + kind);
    expect(edge.getAttribute('TargetMode') ?? 'Internal').toBe('Internal');
    const target = attr(edge, 'Target');
    expect(target).not.toMatch(/[:\\?#]|^\/\//);
    const name = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(owner), target));
    expect(name).not.toMatch(/^\.\.(\/|$)/);
    part(zip, name);
    contentType(types, name, type);
    return { name, edge, file, root };
  };
}

function checkFrame(pic: Element) {
  const transform = one(one(pic, p, 'spPr'), a, 'xfrm');
  const off = one(transform, a, 'off');
  const ext = one(transform, a, 'ext');
  expect([attr(off, 'x'), attr(off, 'y')]).toEqual(['0', '0']);
  expect([attr(ext, 'cx'), attr(ext, 'cy')]).toEqual(frame);
  const fill = one(pic, p, 'blipFill');
  const rects = children(one(fill, a, 'stretch'), a, 'fillRect');
  for (const box of [...rects, ...children(fill, a, 'srcRect')]) {
    for (const side of ['l', 't', 'r', 'b']) expect(box.getAttribute(side) ?? '0').toBe('0');
  }
  const blip = one(fill, a, 'blip');
  expect(blip.hasAttributeNS(rel, 'link')).toBe(false);
  return attr(blip, 'embed', rel);
}

type Input = { id: string; bytes: Buffer };

async function checkDeck(bytes: Buffer, expected: [Input, Input], label?: string) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const types = await xml(zip, '[Content_Types].xml', pkg + 'content-types', 'Types');
  const start = await relationships(zip, types, '');
  const main = start('officeDocument', mime + 'presentation.main+xml').name;
  const presentation = await xml(zip, main, p, 'presentation');
  const size = one(presentation, p, 'sldSz');
  expect([attr(size, 'cx'), attr(size, 'cy')]).toEqual(frame);
  const list = one(presentation, p, 'sldIdLst');
  const ids = children(list, p, 'sldId');
  expect(ids).toHaveLength(2);
  expect(new Set(ids.map(el => attr(el, 'id'))).size).toBe(2);
  const resolveSlide = await relationships(zip, types, main);
  const pages: { slide: string; image: ReturnType<typeof resolveSlide> }[] = [];
  for (const [i, el] of ids.entries()) {
    const slide = resolveSlide('slide', mime + 'slide+xml', attr(el, 'id', rel)).name;
    const root = await xml(zip, slide, p, 'sld');
    expect(root.getElementsByTagNameNS(p, 'pic')).toHaveLength(1);
    const pic = one(one(one(root, p, 'cSld'), p, 'spTree'), p, 'pic');
    const resolveImage = await relationships(zip, types, slide);
    const image = resolveImage('image', 'image/png', checkFrame(pic));
    const media = await part(zip, image.name).async('nodebuffer');
    const input = expected[i];
    expect(media.equals(input.bytes), 'slide ' + (i + 1) + ' expected ' + input.id + ' PNG bytes').toBe(true);
    const decoded = await sharp(media).raw().toBuffer({ resolveWithObject: true });
    expect([decoded.info.width, decoded.info.height]).toEqual([8, 6]);
    pages.push({ slide, image });
    if (label) report(label, main, attr(el, 'id'), attr(el, 'id', rel), slide,
      attr(image.edge, 'Id'), image.name, input.id, media.length, 'bytes equal, 8x6 at 0,0', frame.join('x'));
  }
  expect(pages[0].slide).not.toBe(pages[1].slide);
  expect(pages[0].image.name).not.toBe(pages[1].image.name);
  return { zip, main, presentation, list, ids, pages };
}

// Same opaque RGBA recipe as tests/unit/services/design/pptxExport.test.ts.
async function smallPng(id: string, r: number, g: number, b: number): Promise<Input> {
  const bytes = await sharp({
    create: { width: 8, height: 6, channels: 4, background: { r, g, b, alpha: 1 } },
  }).png().toBuffer();
  return { id, bytes };
}

let red: Input;
let blue: Input;
let green: Input;
let direct: Buffer;
const proof = process.env.PPTX_PROOF_DIR;

beforeAll(async () => {
  if (proof) {
    expect(path.isAbsolute(proof)).toBe(true);
    expect(await fs.readdir(proof)).toEqual([]);
  }
  red = await smallPng('red.png', 255, 0, 0);
  blue = await smallPng('blue.png', 0, 0, 255);
  green = await smallPng('green.png', 0, 255, 0);
  direct = await imagesToPptx([red.bytes, blue.bytes]);
});

function report(...values: (string | number)[]) {
  if (proof) process.stdout.write(values.join(' ') + '\n');
}

async function verify(name: string, bytes: Buffer, expected: [Input, Input]) {
  await checkDeck(bytes, expected, name);
  if (proof) await fs.writeFile(path.join(proof, name), bytes, { flag: 'wx' });
}

it('red then blue', async () => {
  await verify('direct.pptx', direct, [red, blue]);
});

it.each([
  ['swap slide IDs', 'slide 1 expected red.png PNG bytes'],
  ['repeat first image', 'slide 2 expected blue.png PNG bytes'],
  ['remove media', 'missing part:'],
  ['fake PK', 'end of central directory'],
])('rejects %s', async (fault, reason) => {
  const expected: [Input, Input] = [red, blue];
  const { zip, main, presentation, list, ids, pages } = await checkDeck(direct, expected);
  const first = pages[0].image;
  const second = pages[1].image;
  const serializer = new XMLSerializer();
  if (fault === 'swap slide IDs') {
    list.appendChild(ids[0]);
    zip.file(main, serializer.serializeToString(presentation));
  } else if (fault === 'repeat first image') {
    second.edge.setAttribute('Target', posix.relative(posix.dirname(pages[1].slide), first.name));
    zip.file(second.file, serializer.serializeToString(second.root));
  } else if (fault === 'remove media') {
    zip.remove(second.name);
    reason += ' ' + second.name;
  }
  const corrupt = fault === 'fake PK'
    ? Buffer.concat([Buffer.from('PK'), Buffer.alloc(1024)])
    : await zip.generateAsync({ type: 'nodebuffer' });
  expect(corrupt.subarray(0, 2).toString()).toBe('PK');
  expect(corrupt.length).toBeGreaterThan(1000);
  await expect(checkDeck(corrupt, expected)).rejects.toThrow(reason);
  report(fault, 'rejected:', reason);
});

function node(input: Input, x: number, discarded = false) {
  return {
    id: input.id, src: 'data:image/png;base64,' + input.bytes.toString('base64'),
    x, y: 20, width: 8, height: 6, createdAt: 1, ...(discarded ? { discarded } : {}),
  };
}

function bridge(run: string, downloads: string[]) {
  return async (domain: string, action: string, payload: unknown) => {
    expect(domain).toBe(IPC_DOMAINS.WORKSPACE);
    if (action === 'exportCanvasPptx') {
      const data = await handleExportCanvasPptx(payload as Parameters<typeof handleExportCanvasPptx>[0]);
      downloads.push(data.filePath);
      return { success: true, data };
    }
    const { filePath, content } = payload as { filePath: string; content: string };
    expect(path.dirname(filePath)).toBe(run);
    if (action === 'writeFile') {
      await fs.writeFile(filePath, content);
      return { success: true };
    }
    if (action === 'readFile') return { success: true, data: await fs.readFile(filePath, 'utf8') };
    throw new Error('Unexpected workspace action ' + action);
  };
}

it('exports visible nodes before and after a saved reorder', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-pptx-'));
  const run = path.join(root, 'run');
  const downloads: string[] = [];
  const original = store.getState();
  const home = vi.spyOn(os, 'homedir').mockReturnValue(root);
  const state = store.getState;

  async function exportDeck(name: string, expected: [Input, Input]) {
    const hook = renderHook(useDesignCanvasExports);
    try {
      await act(async () => { await hook.result.current.exportCanvasPptx(); });
      expect(state().errorDetail).toBeNull();
      expect(downloads).toHaveLength(1);
      const file = await fs.realpath(downloads.pop()!);
      expect(path.dirname(file)).toBe(path.join(await fs.realpath(root), 'Downloads'));
      report(name, path.relative(root, file));
      await verify(name, await fs.readFile(file), expected);
    } finally {
      hook.unmount();
    }
  }

  try {
    await fs.mkdir(run);
    vi.stubGlobal('domainAPI', { invoke: bridge(run, downloads) });
    state().loadDoc(run, emptyCanvasDoc());
    state().addNode(node(red, 0));
    state().addNode(node(green, 10, true));
    state().addNode(node(blue, 20));
    const [left, sentinel, right] = state().nodes;
    expect(state().nodes.map(n => n.id)).toEqual([red.id, green.id, blue.id]);
    expect(sentinel.discarded).toBe(true);
    expect(left.x).toBeLessThan(right.x);
    await exportDeck('before.pptx', [red, blue]);

    state().deleteNode(left.id);
    state().addNode(left);
    expect(await saveCanvasDoc(run, state().toDoc())).toBe(true);
    state().loadDoc(null, emptyCanvasDoc());
    expect(state().nodes).toEqual([]);
    state().loadDoc(run, await loadCanvasDoc(run));
    expect(state().nodes).toMatchObject([
      node(green, 10, true), node(blue, 20), node(red, 0),
    ]);
    expect(state().nodes.filter(n => !n.discarded).map(n => n.id)).toEqual([blue.id, red.id]);
    report('reopened', ...state().nodes.map(n => [n.id, n.x, n.y, !!n.discarded].join(',')));
    await exportDeck('after.pptx', [blue, red]);
  } finally {
    store.setState(original, true);
    vi.unstubAllGlobals();
    home.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
