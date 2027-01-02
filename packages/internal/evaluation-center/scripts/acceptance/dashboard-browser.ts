import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { redactCommandSecrets } from '@host/security/secretRedaction';
import { chromium, type Page } from 'playwright';
import sharp from 'sharp';
import { oracle } from './dashboard-oracle';

type Box = { x: number; y: number; w: number; h: number };
type Label = Box & { text: string; row: number; control: boolean };
type Mark = Box & { color: number };
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const cx = (b: Box) => b.x + b.w / 2;
const cy = (b: Box) => b.y + b.h / 2;
const region = /^(East|West|North)$/i;
const money = /^[+-]?\d+\.\d{2}$/;
const cents = (s: string) => Number(s.replace('.', ''));
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Segment solid rectangular regions in the actual composited image. DOM dimensions,
// canvas commands and SVG attributes alone don't tell us what was painted.
async function rectangles(png: Buffer) {
  const { data, info: { width, height } } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = new Uint32Array(width * height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = data.readUIntBE(3 * i, 3) + 1;
  const stack = new Int32Array(pixels.length);
  const marks: Mark[] = [];
  for (let i = 0; i < pixels.length; i++) {
    const color = pixels[i];
    if (!color) continue;
    let left = width, right = 0, top = height, bottom = 0, count = 0, size = 1;
    stack[0] = i;
    pixels[i] = 0;
    const visit = (p: number) => {
      if (pixels[p] === color) {
        pixels[p] = 0;
        stack[size++] = p;
      }
    };
    while (size) {
      const p = stack[--size];
      const x = p % width, y = Math.floor(p / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      count++;
      if (x) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      visit(p - width);
      visit(p + width);
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (Math.min(w, h) >= 6 && count >= w * h * 0.72 && Math.min(w, h) < 300) {
      marks.push({ x: left, y: top, w, h, color: color - 1 });
    }
  }
  return marks;
}

async function readLabels(page: Page, png: Buffer) {
  const { labels, canvases } = await page.evaluate(() => {
    const labels: Label[] = [];
    const rows = [...document.querySelectorAll('tr,[role=row]')];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement!;
      if (el.closest('script,style,option,template') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const style = getComputedStyle(el);
      if (style.color === 'rgba(0, 0, 0, 0)' || style.fill === 'transparent' ||
          (el instanceof SVGElement && (style.fill === 'none' || style.fillOpacity === '0'))) continue;
      for (const m of (node.textContent ?? '').matchAll(/[^\s$:,|]+/g)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const { x, y, width: w, height: h } = range.getBoundingClientRect();
        if (w < 2 || h < 5 || x < 0 || y < 0 || x + w > innerWidth || y + h > innerHeight) continue;
        const hit = document.elementFromPoint(x + w / 2, y + h / 2);
        if (!hit || (!el.contains(hit) && !(style.pointerEvents === 'none' && hit.contains(el)))) continue;
        const row = el.closest('tr,[role=row]');
        labels.push({ x, y, w, h, text: m[0].replace('−', '-'), row: row ? rows.indexOf(row) : -1,
          control: Boolean(el.closest('select,button,[role=button],label,[role=tab]')) });
      }
    }
    const canvases = [...document.querySelectorAll('canvas')].filter(c => c.checkVisibility()).map(c => {
      const { x, y, width, height } = c.getBoundingClientRect();
      return { left: Math.round(x), top: Math.round(y), width: Math.floor(width), height: Math.floor(height) };
    });
    return { labels, canvases };
  });
  // For raster text use OCR on the screenshot, never instrument the submission.
  for (const box of canvases) {
    const input = await sharp(png).extract(box).resize(box.width * 3).png().toBuffer();
    const tsv = execFileSync('tesseract', ['stdin', 'stdout', '--psm', '11', 'tsv'], { input, timeout: 10000 }).toString();
    for (const line of tsv.split('\n')) {
      const fields = line.split('\t');
      if (fields[0] !== '5') continue;
      const [x, y, w, h] = fields.slice(6, 10).map(Number);
      labels.push({ x: box.left + x / 3, y: box.top + y / 3, w: w / 3, h: h / 3,
        text: fields[11].replace(/[$,]/g, ''), control: false, row: -1 });
    }
  }
  return labels;
}

function inspect(labels: Label[], marks: Mark[], filter: string, previousColors: Set<number>) {
  const expected = oracle(filter);
  const failures: string[] = [];
  const body = labels.filter(l => !l.control);
  const ids = body.filter(l => /^[A-Z]+\d+$/i.test(l.text));
  const detail = new Set<Label>();
  const rows = ids.map(id => {
    const cells = body.filter(l => id.row >= 0 ? l.row === id.row : Math.abs(cy(l) - cy(id)) < 6);
    cells.forEach(l => detail.add(l));
    const amounts = cells.filter(l => money.test(l.text));
    const names = cells.filter(l => region.test(l.text));
    return [id.text, names.length === 1 ? names[0].text : '?', amounts.length === 1 ? cents(amounts[0].text) : '?'].join('/');
  }).sort();
  if (!same(rows, expected.rows)) failures.push('detail multiset');

  const facts = body.filter(l => !detail.has(l) && l.row < 0);
  const heading = facts.findIndex(l => /^(total|net|overall|grand)$/i.test(l.text));
  const totalLabel = heading < 0 ? undefined : facts.slice(heading + 1, heading + 7).find(l => money.test(l.text));
  const total = totalLabel && cents(totalLabel.text);
  if (total !== expected.total) failures.push('grand total');
  const names = facts.filter(l => region.test(l.text));
  const values = facts.filter(l => l !== totalLabel && money.test(l.text));
  const legend = marks.filter(m => Math.max(m.w, m.h) <= 32).flatMap(m => {
    const name = names.filter(l => Math.abs(cy(l) - cy(m)) <= 10 && l.x >= m.x + m.w - 1 && l.x - m.x - m.w < 24)
      .sort((a, b) => a.x - b.x)[0];
    return name ? [{ name, mark: m }] : [];
  });
  const keys = Object.keys(expected.regions);
  if (!same(legend.map(l => l.name.text), keys)) failures.push('legend membership');
  for (const entry of legend) {
    const amount = values.find(v => Math.abs(cy(v) - cy(entry.name)) <= 6 &&
      v.x >= entry.name.x + entry.name.w && v.x - entry.name.x - entry.name.w < 35);
    if (amount && cents(amount.text) !== expected.regions[entry.name.text]) failures.push('legend amount');
  }
  const categories = names.filter(l => !legend.some(entry => entry.name === l));
  if (!same(categories.map(l => l.text), keys)) failures.push('chart categories');
  const ticks = facts.filter(l => /^\d+(?:\.0+)?$/.test(l.text) && l !== totalLabel);
  // A filtered-out series can leave a stale bar even after its swatch disappears.
  for (const entry of legend) previousColors.add(entry.mark.color);
  const bars = marks.filter(m => Math.max(m.w, m.h) > 32 && previousColors.has(m.color));
  if (bars.length !== keys.length) failures.push('mark count');
  const series = keys.map(key => {
    const amount = expected.regions[key];
    const swatch = legend.find(l => l.name.text === key);
    const label = categories.find(l => l.text === key);
    const bar = bars.find(m => m.color === swatch?.mark.color && label && (
      (Math.abs(cx(label) - cx(m)) <= m.w / 2 && Math.abs(label.y - m.y - m.h) < 55) ||
      (Math.abs(cy(label) - cy(m)) <= m.h / 2 && Math.abs(label.x + label.w - m.x) < 90)
    ));
    if (!bar || !label) {
      failures.push(key + ' mark/category/color');
      return { key };
    }
    const vertical = label.y >= bar.y + bar.h - 3;
    const extent = vertical ? bar.h : bar.w;
    const start = vertical ? bar.y + bar.h : bar.x;
    const along = vertical ? cy : cx;
    const across = vertical ? cx : cy;
    const direction = vertical ? -1 : 1;
    const value = values.find(v => Math.abs(across(v) - across(bar)) <= (vertical ? bar.w : bar.h) / 2 + 5 &&
      Math.abs(along(v) - start - direction * extent) <= (vertical ? 35 : v.w / 2 + 25));
    if (!value || cents(value.text) !== amount) failures.push(key + ' chart label');
    // Allow 3 CSS pixels for tick centering, antialiasing and rounded endpoints only.
    const zero = ticks.find(t => Number(t.text) === 0 && Math.abs(along(t) - start) <= 3);
    const scale = ticks.filter(t => zero && Number(t.text) > 0 && Math.abs(across(t) - across(zero)) < 22 &&
      direction * (along(t) - along(zero)) > 20).sort((a, b) => Number(b.text) - Number(a.text))[0];
    const predicted = scale && zero && direction * (along(scale) - along(zero)) * amount / (Number(scale.text) * 100);
    if (!predicted || Math.abs(predicted - extent) > 3) failures.push(key + ' scale/extent');
    return { key, bar, value: value?.text, zero, scale, predicted, extent };
  });
  if (/\b(?:write_file|read_file|bash|tool_call|pending_approval|npm|undefined|NaN)\b|\/(?:tmp|home|Users|workspace)\//i.test(labels.map(l => l.text).join(' '))) failures.push('internal text');
  return { filter, expected, total, rows, legend, bars, series, labels, failures };
}

async function choose(page: Page, filter: string) {
  const select = page.locator('select:visible').filter({ has: page.locator('option', { hasText: filter }) });
  if (await select.count()) {
    await select.first().selectOption({ label: filter });
    return;
  }
  const name = new RegExp('^' + filter + '$', 'i');
  const button = page.getByRole('button', { name }).or(page.getByRole('tab', { name })).or(page.getByRole('radio', { name }));
  if (await button.count()) await button.first().click();
  else await page.getByText(name).first().click();
}

// Redact individual strings before JSON escaping. Keep raw observations in memory for grading.
export function dashboardJson(value: unknown, secrets: string[] = []) {
  return JSON.stringify(value, (_, field) => {
    if (typeof field !== 'string') return field;
    let text = field;
    for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
    return redactCommandSecrets(text)
      .replaceAll(os.homedir(), '~')
      .replaceAll(os.tmpdir() + '/', '<temp>/')
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/gi, url => {
        const parsed = URL.parse(url);
        return parsed?.origin === 'https://dashboard.invalid' ? parsed.origin + parsed.pathname : '[external URL]';
      });
  }, 2);
}

export async function checkDashboard(source: string, evidence: string) {
  if (!fs.lstatSync(source).isFile()) throw new Error('Expected a regular dashboard.html');
  const copy = path.join(evidence, 'isolated');
  fs.mkdirSync(copy);
  const file = path.join(copy, 'dashboard.html');
  fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL);
  const bytes = fs.readFileSync(file);
  const sha256 = hash(bytes);
  const requests: string[] = [];
  const errors: string[] = [];
  const states: Array<ReturnType<typeof inspect> & { capture: string }> = [];
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    for (const [run, sequence] of [['All', 'West', 'East', 'All'], ['All', 'North', 'West', 'All']].entries()) {
      const previousColors = new Set<number>();
      const context = await browser.newContext({ offline: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1800 } });
      try {
        // Serve just the copied bytes from a synthetic origin. No local file access,
        // directory server, auth state, request passthrough or injected page code.
        const url = 'https://dashboard.invalid/dashboard.html';
        let opened = false;
        await context.route('**/*', route => {
          const request = route.request();
          requests.push(request.url());
          if (!opened && request.url() === url && request.isNavigationRequest()) {
            opened = true;
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body: bytes });
          }
          errors.push('dependency ' + request.url());
          return route.abort();
        });
        await context.routeWebSocket('**/*', socket => {
          errors.push('socket ' + socket.url());
          void socket.close();
        });
        const page = await context.newPage();
        context.on('requestfailed', request => errors.push('failed ' + request.url()));
        page.setDefaultTimeout(3000);
        page.on('pageerror', error => errors.push(String(error)));
        page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
        page.on('popup', popup => { errors.push('popup'); void popup.close(); });
        await page.goto(url);
        for (const [index, filter] of sequence.entries()) {
          const capture = run + '-' + index + '-' + filter + '.png';
          try {
            if (index) await choose(page, filter);
            await page.waitForTimeout(250);
            let png = await page.screenshot();
            for (let trial = 0; trial < 12; trial++) {
              await page.waitForTimeout(120);
              const next = await page.screenshot();
              if (png.equals(next)) break;
              png = next;
              if (trial === 11) errors.push(capture + ' unstable');
            }
            fs.writeFileSync(path.join(evidence, capture), png);
            const result = inspect(await readLabels(page, png), await rectangles(png), filter, previousColors);
            states.push({ capture, ...result });
          } catch (error) {
            errors.push(capture + ' ' + String(error));
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  if (hash(fs.readFileSync(file)) !== sha256 || hash(fs.readFileSync(source)) !== sha256) errors.push('artifact changed');
  const passed = !errors.length && states.length === 8 && states.every(s => !s.failures.length);
  const report = { passed, sha256, requests, errors, states };
  fs.writeFileSync(path.join(evidence, 'browser.json'), dashboardJson(report));
  return report;
}
