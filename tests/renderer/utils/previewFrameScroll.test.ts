// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { rememberPreviewFrameScroll, restorePreviewFrameScroll } from '../../../src/renderer/utils/previewFrameBridge';
import { runPreviewFrameDriver } from '../../../src/renderer/utils/previewFrameDriver';
import { createHtmlLocalitySelection } from '../../../src/renderer/utils/htmlLocality';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function load(revision: number, path: string, version?: number) {
  const iframe = document.body.appendChild(document.createElement('iframe'));
  const source = iframe.contentWindow!;
  const send = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  restorePreviewFrameScroll(iframe, revision, path, version);
  return { iframe, send, report(x: unknown, y: number, from = source, rev = revision) {
    const data = { type: 'neo-preview-scroll', revision: rev, x, y };
    rememberPreviewFrameScroll(new MessageEvent('message', { source: from, data }), iframe, revision);
  } };
}

it('restores only current frame scroll on same-key reload across unmounts', () => {
  const first = load(1, 'signup.html');
  first.report(10, 750);
  first.report(1, 2, window);
  first.report(1, 3, first.iframe.contentWindow!, 0);
  first.report('10', 4);
  first.report(10, Infinity);
  first.iframe.remove();
  const next = load(2, 'signup.html');
  expect(next.send).toHaveBeenCalledWith({ type: 'neo-preview-restore-scroll', revision: 2, x: 10, y: 750 }, '*');
  next.report(0, 0);
  expect(load(3, 'signup.html').send).toHaveBeenCalledWith(expect.objectContaining({ y: 0 }), '*');
});

it('starts fresh when switching files or published versions', () => {
  load(4, 'one.html').report(0, 300);
  const other = load(5, 'two.html');
  expect(other.send).not.toHaveBeenCalled();
  other.report(0, 500);
  const published = load(6, 'two.html', 1);
  expect(published.send).not.toHaveBeenCalled();
  published.report(0, 400);
  expect(load(7, 'two.html', 1).send).toHaveBeenCalledWith(expect.objectContaining({ y: 400 }), '*');
  expect(load(8, 'two.html', 2).send).not.toHaveBeenCalled();
  expect(load(9, 'one.html').send).not.toHaveBeenCalled();
});

it('retries after layout and reports the clamped actual scroll, coalescing scroll events', () => {
  const frame = document.body.appendChild(document.createElement('iframe')).contentWindow!;
  const send = vi.spyOn(frame.parent, 'postMessage').mockImplementation(() => {});
  const frames: FrameRequestCallback[] = [];
  frame.requestAnimationFrame = (cb) => frames.push(cb);
  frame.scrollTo = vi.fn((options: ScrollToOptions) => {
    Object.assign(frame, { scrollX: options.left, scrollY: Math.min(320, options.top!) });
  }) as typeof frame.scrollTo;
  vi.stubGlobal('window', frame);
  runPreviewFrameDriver(createHtmlLocalitySelection, 10, 1000, 100, 1000);
  const data = { type: 'neo-preview-restore-scroll', revision: 10, x: 8, y: 900 };
  frame.dispatchEvent(new MessageEvent('message', { source: frame.parent, data }));
  frames.shift()!(0);
  frames.shift()!(16);
  expect(frame.scrollTo).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith({ type: 'neo-preview-scroll-restored', revision: 10, x: 8, y: 320 }, '*');
  frame.dispatchEvent(new Event('scroll'));
  frame.dispatchEvent(new Event('scroll'));
  expect(frames).toHaveLength(1);
  frames.shift()!(32);
  expect(send).toHaveBeenLastCalledWith({ type: 'neo-preview-scroll', revision: 10, x: 8, y: 320 }, '*');
});

it('keeps repeated local fragment clicks inside srcdoc and respects page handlers', () => {
  document.body.innerHTML = '<a href="#a%20b"><span>go</span></a><section id="a b"></section>';
  const scroll = vi.fn();
  document.querySelector('section')!.scrollIntoView = scroll;
  runPreviewFrameDriver(createHtmlLocalitySelection, 11, 1000, 100, 1000);
  const go = document.querySelector('span')!;
  const click = () => go.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(click()).toBe(false);
  expect(click()).toBe(false);
  go.onclick = e => e.preventDefault();
  click();
  expect(scroll).toHaveBeenCalledTimes(2);
});
