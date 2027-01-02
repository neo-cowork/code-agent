// ============================================================================
// Whitelisted DOM Element Inspector & Live CSS Style Preview Helpers
// Browser Workbench 2.0 — strictly validated, no arbitrary script passthrough.
// ============================================================================

import type { Page } from 'playwright';
import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewEntry,
  BrowserStylePreviewPatch,
  BrowserStylePreviewResult,
} from '../../../../shared/contract/desktop';

const MAX_SELECTOR_LENGTH = 512;
const MAX_TEXT_PATCH_LENGTH = 500;
const MAX_CSS_VALUE_LENGTH = 128;
const MAX_AREA_ELEMENTS = 24;

/** Rejects dangerous CSS constructs (url(), expression(), rule breaks, script schemes). */
const UNSAFE_CSS_VALUE_RE = /(?:url\s*\(|expression\s*\(|javascript:|data:|@import|behavior\s*:|[;{}<>\\])/i;

const STYLE_PROPERTIES: ReadonlyArray<Exclude<keyof BrowserStylePreviewPatch, 'textContent'>> = [
  'color',
  'backgroundColor',
  'fontSize',
  'padding',
  'margin',
];

function isLocalhostUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return (
      hostname === 'localhost'
      || hostname === '127.0.0.1'
      || hostname === '::1'
      || hostname === '[::1]'
      || hostname.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

function hasForbiddenControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f)) {
      return true;
    }
  }
  return false;
}

function validateStylePreviewPatch(
  rawPatch: unknown,
): { ok: true; patch: BrowserStylePreviewPatch } | { ok: false; error: string } {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    return { ok: false, error: 'Style preview patch must be an object.' };
  }
  const input = rawPatch as Record<string, unknown>;
  const allowedKeys = new Set<string>(['textContent', ...STYLE_PROPERTIES]);
  const patch: BrowserStylePreviewPatch = {};
  let count = 0;

  for (const [key, value] of Object.entries(input)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `Unsupported style preview property: ${key}` };
    }
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      return { ok: false, error: `Style preview property ${key} must be a string.` };
    }
    if (key === 'textContent') {
      if (value.length > MAX_TEXT_PATCH_LENGTH) {
        return { ok: false, error: 'textContent exceeds maximum preview length.' };
      }
      if (hasForbiddenControlChar(value)) {
        return { ok: false, error: 'textContent contains forbidden control characters.' };
      }
      patch.textContent = value;
      count += 1;
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > MAX_CSS_VALUE_LENGTH) {
      return { ok: false, error: `CSS value for ${key} exceeds maximum length.` };
    }
    if (UNSAFE_CSS_VALUE_RE.test(trimmed)) {
      return { ok: false, error: `CSS value for ${key} contains forbidden syntax.` };
    }
    patch[key as Exclude<keyof BrowserStylePreviewPatch, 'textContent'>] = trimmed;
    count += 1;
  }

  if (count === 0) {
    return { ok: false, error: 'Style preview patch must include at least one property.' };
  }
  return { ok: true, patch };
}

function validateSelector(selector: unknown): string {
  if (typeof selector !== 'string') {
    throw new Error('CSS selector must be a string.');
  }
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > MAX_SELECTOR_LENGTH) {
    throw new Error('CSS selector is empty or exceeds maximum length.');
  }
  return trimmed;
}

/**
 * Inspect the real DOM element at viewport CSS coordinates (x, y).
 * Extracts selector, bounding rect, accessible name, computed styles, and
 * React component metadata (`__reactFiber$`) ONLY on localhost pages.
 */
export async function inspectBrowserElementAtPointOnPage(
  page: Page,
  x: number,
  y: number,
): Promise<BrowserInspectedElement | null> {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new Error('Inspection coordinates must be non-negative finite numbers.');
  }
  const localhost = isLocalhostUrl(page.url());
  const result = await page.evaluate(
    ({ pointX, pointY, allowReactFiber }: { pointX: number; pointY: number; allowReactFiber: boolean }) => {
      const target = document.elementFromPoint(pointX, pointY);
      if (!target || !(target instanceof Element)) return null;

      const escapeIdent = (val: string): string => {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
          return CSS.escape(val);
        }
        return val.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
      };

      const buildSelector = (el: Element): string => {
        if (el.id) {
          const byId = `#${escapeIdent(el.id)}`;
          if (document.querySelectorAll(byId).length === 1) return byId;
        }
        const testId = el.getAttribute('data-testid');
        if (testId) {
          const byTestId = `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
          if (document.querySelectorAll(byTestId).length === 1) return byTestId;
        }
        const parts: string[] = [];
        let current: Element | null = el;
        let depth = 0;
        while (current?.nodeType === 1 && depth < 6) {
          const currentEl: Element = current;
          let seg = currentEl.tagName.toLowerCase();
          const classes = Array.from(currentEl.classList)
            .filter((cls) => cls && !cls.startsWith('hover:') && !cls.includes(':'))
            .slice(0, 2);
          if (classes.length > 0) {
            seg += `.${classes.map(escapeIdent).join('.')}`;
          }
          const parent: Element | null = currentEl.parentElement;
          if (parent) {
            const siblings = Array.from(parent.children).filter(
              (child) => child.tagName === currentEl.tagName,
            );
            if (siblings.length > 1) {
              const index = siblings.indexOf(currentEl) + 1;
              seg += `:nth-of-type(${index})`;
            }
          }
          parts.unshift(seg);
          const candidate = parts.join(' > ');
          if (document.querySelectorAll(candidate).length === 1) return candidate;
          current = parent;
          depth += 1;
        }
        return parts.join(' > ');
      };

      const getAccessibleName = (el: Element): string | null => {
        const ariaLabel = el.getAttribute('aria-label')?.trim();
        if (ariaLabel) return ariaLabel.slice(0, 120);
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const text = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim() || '')
            .filter(Boolean)
            .join(' ')
            .trim();
          if (text) return text.slice(0, 120);
        }
        const alt = el.getAttribute('alt')?.trim();
        if (alt) return alt.slice(0, 120);
        const title = el.getAttribute('title')?.trim();
        if (title) return title.slice(0, 120);
        const placeholder = el.getAttribute('placeholder')?.trim();
        if (placeholder) return placeholder.slice(0, 120);
        if (el instanceof HTMLElement && el.id) {
          const label = document.querySelector(`label[for="${el.id.replace(/"/g, '\\"')}"]`);
          const labelText = label?.textContent?.trim();
          if (labelText) return labelText.slice(0, 120);
        }
        const text = el.textContent?.trim().replace(/\s+/g, ' ');
        return text ? text.slice(0, 120) : null;
      };

      const extractReactComponents = (el: Element): string[] => {
        if (!allowReactFiber) return [];
        const fiberKey = Object.keys(el).find(
          (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'),
        );
        if (!fiberKey) return [];
        const names: string[] = [];
        let fiber = (el as unknown as Record<string, unknown>)[fiberKey] as
          | { type?: unknown; return?: unknown }
          | null
          | undefined;
        let hops = 0;
        while (fiber && hops < 18 && names.length < 5) {
          const fiberType = fiber.type;
          let name: string | null = null;
          if (typeof fiberType === 'function') {
            const fn = fiberType as { displayName?: string; name?: string };
            name = fn.displayName || fn.name || null;
          } else if (fiberType && typeof fiberType === 'object') {
            const obj = fiberType as { displayName?: string; render?: { displayName?: string; name?: string } };
            name = obj.displayName || obj.render?.displayName || obj.render?.name || null;
          }
          if (
            name
            && !name.startsWith('_')
            && name !== 'Fragment'
            && name !== 'Suspense'
            && !names.includes(name)
          ) {
            names.push(name);
          }
          fiber = fiber.return as typeof fiber;
          hops += 1;
        }
        return names;
      };

      const rect = target.getBoundingClientRect();
      const computed = window.getComputedStyle(target);
      const reactStack = extractReactComponents(target);

      return {
        tagName: target.tagName.toLowerCase(),
        selector: buildSelector(target),
        accessibleName: getAccessibleName(target),
        role: target.getAttribute('role') || null,
        textSnippet: (target.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120),
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        computedStyles: {
          color: computed.color || '',
          backgroundColor: computed.backgroundColor || '',
          fontFamily: computed.fontFamily || '',
          fontSize: computed.fontSize || '',
          fontWeight: computed.fontWeight || '',
          lineHeight: computed.lineHeight || '',
          padding: computed.padding || '',
          margin: computed.margin || '',
          borderRadius: computed.borderRadius || '',
        },
        reactComponentName: reactStack[0] ?? null,
        ...(reactStack.length > 0 ? { reactComponentStack: reactStack } : {}),
        isLocalhost: allowReactFiber,
      };
    },
    { pointX: x, pointY: y, allowReactFiber: localhost },
  );

  return result;
}

/**
 * Inspect visible DOM elements contained within or intersecting a dragged area rectangle.
 */
export async function inspectBrowserElementsInRectOnPage(
  page: Page,
  rect: BrowserInspectedElementRect,
): Promise<BrowserAreaInspectionResult> {
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || rect.width <= 0
    || rect.height <= 0
  ) {
    throw new Error('Area inspection rectangle must have positive finite dimensions.');
  }
  const normalizedRect: BrowserInspectedElementRect = {
    x: Math.max(0, Math.round(rect.x)),
    y: Math.max(0, Math.round(rect.y)),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
  const localhost = isLocalhostUrl(page.url());
  const elements = await page.evaluate(
    ({
      area,
      limit,
      allowReactFiber,
    }: {
      area: BrowserInspectedElementRect;
      limit: number;
      allowReactFiber: boolean;
    }) => {
      const escapeIdent = (val: string): string => {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
          return CSS.escape(val);
        }
        return val.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
      };
      const buildSelector = (el: Element): string => {
        if (el.id) return `#${escapeIdent(el.id)}`;
        const testId = el.getAttribute('data-testid');
        if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
        const classes = Array.from(el.classList).filter((c) => c && !c.includes(':')).slice(0, 2);
        return classes.length > 0
          ? `${el.tagName.toLowerCase()}.${classes.map(escapeIdent).join('.')}`
          : el.tagName.toLowerCase();
      };
      const areaRight = area.x + area.width;
      const areaBottom = area.y + area.height;
      const candidates = Array.from(
        document.querySelectorAll('h1,h2,h3,h4,p,a,button,input,textarea,select,img,label,span,li,section,article,div'),
      );
      const out: BrowserInspectedElement[] = [];
      const seenSelectors = new Set<string>();

      for (const el of candidates) {
        if (out.length >= limit) break;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        // Require center point or >= 50% overlap inside dragged region
        const interLeft = Math.max(area.x, r.left);
        const interTop = Math.max(area.y, r.top);
        const interRight = Math.min(areaRight, r.right);
        const interBottom = Math.min(areaBottom, r.bottom);
        if (interRight <= interLeft || interBottom <= interTop) continue;
        const interArea = (interRight - interLeft) * (interBottom - interTop);
        const elArea = r.width * r.height;
        if (interArea / Math.max(1, elArea) < 0.5) continue;
        const computed = window.getComputedStyle(el);
        if (computed.display === 'none' || computed.visibility === 'hidden' || computed.opacity === '0') {
          continue;
        }
        // Skip generic wrapper divs that have multiple child elements and no direct text
        if (el.tagName === 'DIV' && el.children.length > 0) continue;
        const selector = buildSelector(el);
        if (seenSelectors.has(selector)) continue;
        seenSelectors.add(selector);

        out.push({
          tagName: el.tagName.toLowerCase(),
          selector,
          accessibleName: el.getAttribute('aria-label') || el.getAttribute('alt') || null,
          role: el.getAttribute('role') || null,
          textSnippet: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
          rect: {
            x: Math.round(r.x),
            y: Math.round(r.y),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          computedStyles: {
            color: computed.color || '',
            backgroundColor: computed.backgroundColor || '',
            fontFamily: computed.fontFamily || '',
            fontSize: computed.fontSize || '',
            fontWeight: computed.fontWeight || '',
            lineHeight: computed.lineHeight || '',
            padding: computed.padding || '',
            margin: computed.margin || '',
            borderRadius: computed.borderRadius || '',
          },
          isLocalhost: allowReactFiber,
        });
      }
      return out;
    },
    { area: normalizedRect, limit: MAX_AREA_ELEMENTS, allowReactFiber: localhost },
  );

  return {
    rect: normalizedRect,
    elements,
  };
}

/**
 * Apply whitelisted live CSS / text preview overrides to an element on the managed page.
 * Original values are backed up in-page so `clearBrowserStylePreviewOnPage` cleanly reverts them.
 */
export async function applyBrowserStylePreviewOnPage(
  page: Page,
  rawSelector: string,
  rawPatch: BrowserStylePreviewPatch,
): Promise<BrowserStylePreviewResult> {
  const selector = validateSelector(rawSelector);
  const validated = validateStylePreviewPatch(rawPatch);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const patch = validated.patch;

  const diffs = await page.evaluate(
    ({ sel, stylePatch }: { sel: string; stylePatch: BrowserStylePreviewPatch }) => {
      const el = document.querySelector(sel);
      if (!el || !(el instanceof HTMLElement)) {
        return null;
      }
      const win = window as unknown as {
        __neoStylePreviewBackups?: Map<
          string,
          {
            element: HTMLElement;
            inlineStyles: Partial<Record<string, string>>;
            textContent?: string;
            hadTextOverride?: boolean;
          }
        >;
      };
      win.__neoStylePreviewBackups ??= new Map();
      let backup = win.__neoStylePreviewBackups.get(sel);
      if (backup?.element !== el) {
        backup = { element: el, inlineStyles: {} };
        win.__neoStylePreviewBackups.set(sel, backup);
      }

      const computed = window.getComputedStyle(el);
      const recorded: BrowserStylePreviewEntry[] = [];

      if (stylePatch.textContent !== undefined) {
        if (!backup.hadTextOverride) {
          backup.textContent = el.textContent ?? '';
          backup.hadTextOverride = true;
        }
        const before = backup.textContent ?? '';
        el.textContent = stylePatch.textContent;
        if (before !== stylePatch.textContent) {
          recorded.push({
            selector: sel,
            property: 'textContent',
            before,
            after: stylePatch.textContent,
          });
        }
      }

      const styleKeys: Array<Exclude<keyof BrowserStylePreviewPatch, 'textContent'>> = [
        'color',
        'backgroundColor',
        'fontSize',
        'padding',
        'margin',
      ];
      for (const prop of styleKeys) {
        const nextVal = stylePatch[prop];
        if (nextVal === undefined) continue;
        if (!(prop in backup.inlineStyles)) {
          backup.inlineStyles[prop] = el.style[prop];
        }
        const before = computed[prop] || backup.inlineStyles[prop] || '';
        el.style[prop] = nextVal;
        if (before !== nextVal) {
          recorded.push({
            selector: sel,
            property: prop,
            before,
            after: nextVal,
          });
        }
      }

      return recorded;
    },
    { sel: selector, stylePatch: patch },
  );

  if (diffs === null) {
    return { applied: false, selector, diffs: [] };
  }
  return { applied: true, selector, diffs };
}

/**
 * Revert live style preview overrides for a specific selector or all previewed elements on the page.
 */
export async function clearBrowserStylePreviewOnPage(
  page: Page,
  rawSelector?: string,
): Promise<{ cleared: boolean }> {
  const selector = rawSelector !== undefined ? validateSelector(rawSelector) : undefined;
  const cleared = await page.evaluate((sel: string | undefined) => {
    const win = window as unknown as {
      __neoStylePreviewBackups?: Map<
        string,
        {
          element: HTMLElement;
          inlineStyles: Partial<Record<string, string>>;
          textContent?: string;
          hadTextOverride?: boolean;
        }
      >;
    };
    const backups = win.__neoStylePreviewBackups;
    if (!backups?.size) return false;

    const restoreOne = (key: string) => {
      const entry = backups.get(key);
      if (!entry) return false;
      for (const [prop, original] of Object.entries(entry.inlineStyles)) {
        (entry.element.style as unknown as Record<string, string>)[prop] = original ?? '';
      }
      if (entry.hadTextOverride && entry.textContent !== undefined) {
        entry.element.textContent = entry.textContent;
      }
      backups.delete(key);
      return true;
    };

    if (sel) {
      return restoreOne(sel);
    }
    let any = false;
    for (const key of Array.from(backups.keys())) {
      if (restoreOne(key)) any = true;
    }
    return any;
  }, selector);

  return { cleared };
}
