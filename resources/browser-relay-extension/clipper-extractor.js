/* Agent Neo unified Clipper extractor & URL helpers.
 * Safe in Service Worker (importScripts), extension pages, and unit tests.
 */
(function attachNeoClipperExtractor(root) {
  const DEFAULT_WEB_SERVER_URL = 'http://127.0.0.1:8180';
  const DEFAULT_CAPTURE_API_URL = 'http://127.0.0.1:8080';
  const TAKEOVER_OVERLAY_ID = 'neo-takeover-overlay-root';
  const TAKEOVER_OVERLAY_ATTR = 'data-neo-internal-overlay';
  const MIN_CLIP_CONTENT_LENGTH = 100;
  const MAX_EXCERPT_LENGTH = 4000;
  const MAX_SELECTION_LENGTH = 8000;
  const MAX_CONTENT_LENGTH = 100000;

  const SKIP_PREFIXES = Object.freeze([
    'chrome://',
    'chrome-extension://',
    'about:',
    'edge://',
    'brave://',
    'devtools://',
    'file://',
    'data:',
    'blob:',
    'chrome-search://',
    'new-tab-page',
  ]);

  const REMOVE_SELECTORS = Object.freeze([
    `#${TAKEOVER_OVERLAY_ID}`,
    `[${TAKEOVER_OVERLAY_ATTR}]`,
    'script',
    'style',
    'nav',
    'header',
    'footer',
    'iframe',
    'noscript',
    '.ad',
    '.ads',
    '.advertisement',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="contentinfo"]',
  ]);

  const MAIN_SELECTORS = Object.freeze([
    'article',
    'main',
    '[role="main"]',
    '.post-content',
    '.article-content',
    '.entry-content',
  ]);

  function shouldSkipUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return true;
    const normalized = url.trim().toLowerCase();
    return SKIP_PREFIXES.some((prefix) => normalized.startsWith(prefix));
  }

  /**
   * Normalize and strictly validate that a server URL points to loopback HTTP.
   * Prevents accidentally exfiltrating page content or tokens to non-local hosts.
   */
  function normalizeLoopbackUrl(rawUrl, fallbackUrl = DEFAULT_WEB_SERVER_URL) {
    const candidate = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : fallbackUrl;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const hostname = parsed.hostname.toLowerCase();
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') return null;
    if (parsed.search || parsed.hash) return null;
    const port = parsed.port ? Number(parsed.port) : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return `${parsed.protocol}//${hostname}:${port}`;
  }

  function isOverlayElement(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.id === TAKEOVER_OVERLAY_ID) return true;
    if (typeof node.getAttribute === 'function' && node.getAttribute(TAKEOVER_OVERLAY_ATTR)) {
      return true;
    }
    return false;
  }

  function htmlToText(el) {
    if (!el || isOverlayElement(el)) return '';
    let text = '';
    const childNodes = el.childNodes || [];
    for (const node of childNodes) {
      if (node.nodeType === 3 /* Node.TEXT_NODE */) {
        const trimmed = String(node.textContent || '').trim();
        if (trimmed) text += `${trimmed} `;
      } else if (node.nodeType === 1 /* Node.ELEMENT_NODE */) {
        if (isOverlayElement(node)) continue;
        const tag = String(node.tagName || '').toLowerCase();
        if (/^h[1-6]$/.test(tag)) {
          const level = Number(tag[1]);
          const heading = String(node.textContent || '').trim();
          if (heading) text += `\n${'#'.repeat(level)} ${heading}\n\n`;
        } else if (tag === 'p') {
          const para = String(node.textContent || '').trim();
          if (para) text += `${para}\n\n`;
        } else if (tag === 'li') {
          const item = String(node.textContent || '').trim();
          if (item) text += `- ${item}\n`;
        } else if (tag === 'br') {
          text += '\n';
        } else if (tag === 'pre' || tag === 'code') {
          const code = String(node.textContent || '').trim();
          if (code) text += `\n\`\`\`\n${code}\n\`\`\`\n\n`;
        } else if (tag === 'a') {
          const href = typeof node.getAttribute === 'function' ? node.getAttribute('href') : '';
          const linkText = String(node.textContent || '').trim();
          text += href && linkText ? `[${linkText}](${href}) ` : `${linkText} `;
        } else if (tag === 'img') {
          const alt = typeof node.getAttribute === 'function' ? node.getAttribute('alt') : '';
          if (alt) text += `[Image: ${alt}] `;
        } else {
          text += htmlToText(node);
        }
      }
    }
    return text.replace(/\n{3,}/g, '\n\n').trim();
  }

  function getMetadata(doc) {
    const meta = {};
    if (!doc || typeof doc.querySelector !== 'function') return meta;
    const readMeta = (selectors) => {
      for (const selector of selectors) {
        const el = doc.querySelector(selector);
        const content = el && typeof el.getAttribute === 'function' ? el.getAttribute('content') : null;
        if (content && content.trim()) return content.trim();
      }
      return '';
    };
    const author = readMeta(['meta[name="author"]', 'meta[property="article:author"]']);
    if (author) meta.author = author;
    const publishDate = readMeta(['meta[property="article:published_time"]', 'meta[name="date"]']);
    if (publishDate) meta.publishDate = publishDate;
    const description = readMeta(['meta[name="description"]', 'meta[property="og:description"]']);
    if (description) meta.description = description;
    const keywords = readMeta(['meta[name="keywords"]']);
    if (keywords) meta.keywords = keywords;
    return meta;
  }

  function extractPageSnapshot(doc, win) {
    const url = String(win?.location?.href || doc?.URL || '');
    const title = String(doc?.title || '').trim();
    const rawSelection = typeof win?.getSelection === 'function'
      ? String(win.getSelection()?.toString() || '').trim()
      : '';
    const selection = rawSelection.slice(0, MAX_SELECTION_LENGTH);

    let content = '';
    if (doc && typeof doc.cloneNode === 'function') {
      const cloned = doc.cloneNode(true);
      if (cloned && typeof cloned.querySelectorAll === 'function') {
        for (const selector of REMOVE_SELECTORS) {
          for (const el of cloned.querySelectorAll(selector)) {
            if (typeof el.remove === 'function') el.remove();
          }
        }
      }
      let mainEl = null;
      if (cloned && typeof cloned.querySelector === 'function') {
        for (const selector of MAIN_SELECTORS) {
          mainEl = cloned.querySelector(selector);
          if (mainEl) break;
        }
      }
      content = htmlToText(mainEl || cloned?.body || cloned?.documentElement).slice(0, MAX_CONTENT_LENGTH);
    }

    return {
      url,
      title,
      content,
      excerpt: content.slice(0, MAX_EXCERPT_LENGTH),
      selection,
      metadata: getMetadata(doc),
    };
  }

  function buildCapturePayload(extraction) {
    if (!extraction || typeof extraction !== 'object') return null;
    const url = typeof extraction.url === 'string' ? extraction.url.trim() : '';
    const title = typeof extraction.title === 'string' && extraction.title.trim()
      ? extraction.title.trim()
      : url;
    const content = typeof extraction.content === 'string' ? extraction.content.trim() : '';
    if (!title || content.length < MIN_CLIP_CONTENT_LENGTH) return null;
    const metadata = extraction.metadata && typeof extraction.metadata === 'object'
      ? { ...extraction.metadata }
      : {};
    return {
      url,
      title,
      content: content.slice(0, MAX_CONTENT_LENGTH),
      source: 'browser_extension',
      metadata,
    };
  }

  function formatTabContextChip(tabContext) {
    if (!tabContext || typeof tabContext !== 'object') return null;
    const title = String(tabContext.title || '').trim() || String(tabContext.url || '').trim() || 'Tab';
    const url = String(tabContext.url || '').trim();
    const selection = String(tabContext.selection || '').trim().slice(0, MAX_SELECTION_LENGTH);
    const excerpt = String(tabContext.excerpt || tabContext.content || '').trim().slice(0, MAX_EXCERPT_LENGTH);
    const shortTitle = title.length > 36 ? `${title.slice(0, 35)}…` : title;
    const lines = [`[Tab Context: ${title}]`];
    if (url) lines.push(`URL: ${url}`);
    if (selection) {
      lines.push('Selected text:');
      lines.push(selection);
    } else if (excerpt) {
      lines.push('Page excerpt:');
      lines.push(excerpt);
    }
    return {
      label: `@Tab · ${shortTitle}`,
      title,
      url,
      selection,
      excerpt,
      promptBlock: lines.join('\n'),
    };
  }

  function stripTakeoverOverlayFromHtml(html) {
    if (typeof html !== 'string' || !html) return html;
    if (!html.includes(TAKEOVER_OVERLAY_ID) && !html.includes(TAKEOVER_OVERLAY_ATTR)) {
      return html;
    }
    // Assumes the overlay host contains no nested same-tag light-DOM children
    // (the takeover UI renders inside an isolated Shadow DOM root).
    let result = html.replace(
      new RegExp(`<([a-z0-9-]+)[^>]*\\bid=["']${TAKEOVER_OVERLAY_ID}["'][^>]*>[\\s\\S]*?</\\1>`, 'gi'),
      '',
    );
    result = result.replace(
      new RegExp(`<([a-z0-9-]+)[^>]*\\b${TAKEOVER_OVERLAY_ATTR}=["'][^"']*["'][^>]*>[\\s\\S]*?</\\1>`, 'gi'),
      '',
    );
    return result;
  }

  function stripTakeoverOverlayFromAxTree(nodes) {
    if (!Array.isArray(nodes) || nodes.length === 0) return [];
    const excludedIds = new Set();
    const childrenById = new Map();
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const nodeId = node.nodeId !== undefined ? String(node.nodeId) : null;
      if (nodeId && Array.isArray(node.childIds)) {
        childrenById.set(nodeId, node.childIds.map(String));
      }
      const domAttrs = Array.isArray(node.attributes) ? node.attributes : [];
      const props = Array.isArray(node.properties) ? node.properties : [];
      const isOverlayNode = String(node.name?.value || '').includes(TAKEOVER_OVERLAY_ID)
        || props.some((p) => String(p?.name || '') === TAKEOVER_OVERLAY_ATTR)
        || domAttrs.some((entry) => String(entry) === TAKEOVER_OVERLAY_ID || String(entry) === TAKEOVER_OVERLAY_ATTR);
      if (isOverlayNode && nodeId) {
        excludedIds.add(nodeId);
      }
    }
    if (excludedIds.size === 0) return nodes;
    const queue = [...excludedIds];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const childId of childrenById.get(current) || []) {
        if (!excludedIds.has(childId)) {
          excludedIds.add(childId);
          queue.push(childId);
        }
      }
    }
    return nodes
      .filter((node) => node?.nodeId === undefined || !excludedIds.has(String(node.nodeId)))
      .map((node) => {
        if (!Array.isArray(node?.childIds)) return node;
        const filteredChildren = node.childIds.filter((id) => !excludedIds.has(String(id)));
        return filteredChildren.length === node.childIds.length
          ? node
          : { ...node, childIds: filteredChildren };
      });
  }

  function stripTakeoverOverlayFromDomSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return snapshot;
    const strings = Array.isArray(snapshot.strings) ? snapshot.strings : null;
    const documents = Array.isArray(snapshot.documents) ? snapshot.documents : null;
    if (!strings || !documents) return snapshot;

    const markerIndices = new Set();
    strings.forEach((value, index) => {
      if (value === TAKEOVER_OVERLAY_ID || value === TAKEOVER_OVERLAY_ATTR) {
        markerIndices.add(index);
      }
    });
    if (markerIndices.size === 0) return snapshot;

    const cleanedDocuments = documents.map((doc) => {
      const nodes = doc?.nodes;
      if (!nodes || !Array.isArray(nodes.parentIndex) || !Array.isArray(nodes.attributes)) {
        return doc;
      }
      const excluded = new Set();
      nodes.attributes.forEach((attrList, nodeIndex) => {
        if (!Array.isArray(attrList)) return;
        for (const strIdx of attrList) {
          if (markerIndices.has(strIdx)) {
            excluded.add(nodeIndex);
            break;
          }
        }
      });
      if (excluded.size === 0) return doc;
      // Cascade exclusion to descendants via parentIndex.
      let changed = true;
      while (changed) {
        changed = false;
        nodes.parentIndex.forEach((parentIdx, nodeIndex) => {
          if (excluded.has(parentIdx) && !excluded.has(nodeIndex)) {
            excluded.add(nodeIndex);
            changed = true;
          }
        });
      }
      const indexMap = new Map();
      let nextIdx = 0;
      for (let i = 0; i < nodes.parentIndex.length; i += 1) {
        if (!excluded.has(i)) indexMap.set(i, nextIdx++);
      }
      const filterNodeArray = (arr) => (Array.isArray(arr) ? arr.filter((_, i) => !excluded.has(i)) : arr);
      const cleanedNodes = { ...nodes };
      for (const [key, value] of Object.entries(nodes)) {
        if (key === 'parentIndex') {
          cleanedNodes.parentIndex = value
            .filter((_, i) => !excluded.has(i))
            .map((parentIdx) => (indexMap.has(parentIdx) ? indexMap.get(parentIdx) : -1));
        } else if (Array.isArray(value) && value.length === nodes.parentIndex.length) {
          cleanedNodes[key] = filterNodeArray(value);
        }
      }
      const cleanedDoc = { ...doc, nodes: cleanedNodes };
      if (doc.layout && Array.isArray(doc.layout.nodeIndex)) {
        const keepLayout = doc.layout.nodeIndex.map((nIdx) => !excluded.has(nIdx));
        const cleanedLayout = { ...doc.layout };
        for (const [key, value] of Object.entries(doc.layout)) {
          if (key === 'nodeIndex') {
            cleanedLayout.nodeIndex = value
              .filter((_, i) => keepLayout[i])
              .map((nIdx) => indexMap.get(nIdx));
          } else if (Array.isArray(value) && value.length === keepLayout.length) {
            cleanedLayout[key] = value.filter((_, i) => keepLayout[i]);
          }
        }
        cleanedDoc.layout = cleanedLayout;
      }
      return cleanedDoc;
    });

    return { ...snapshot, documents: cleanedDocuments };
  }

  root.NEO_CLIPPER_EXTRACTOR = Object.freeze({
    DEFAULT_WEB_SERVER_URL,
    DEFAULT_CAPTURE_API_URL,
    TAKEOVER_OVERLAY_ID,
    TAKEOVER_OVERLAY_ATTR,
    MIN_CLIP_CONTENT_LENGTH,
    SKIP_PREFIXES,
    shouldSkipUrl,
    normalizeLoopbackUrl,
    htmlToText,
    getMetadata,
    extractPageSnapshot,
    buildCapturePayload,
    formatTabContextChip,
    stripTakeoverOverlayFromHtml,
    stripTakeoverOverlayFromAxTree,
    stripTakeoverOverlayFromDomSnapshot,
  });
})(globalThis);
