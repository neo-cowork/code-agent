import { describe, expect, it } from 'vitest';
import { validateBrowserWorkbenchUrl } from '../../../src/host/services/infra/browser/browserUrlPolicy';

describe('validateBrowserWorkbenchUrl', () => {
  const defaultPolicy = { allowedHosts: [], blockedHosts: [] };

  it('blocks file:// URLs and directs agents to validate_html_in_app', () => {
    const res = validateBrowserWorkbenchUrl('file:///tmp/demo/index.html', defaultPolicy);
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.reason).toContain('URL is blocked by Browser Workbench policy:');
      expect(res.reason).toContain('validate_html_in_app');
    }
  });

  it('keeps non-file blocked URLs without the local HTML hint', () => {
    const res = validateBrowserWorkbenchUrl('ftp://example.com/file.txt', defaultPolicy);
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.reason).toBe('URL is blocked by Browser Workbench policy: ftp://example.com/file.txt');
    }
  });

  it('allows standard http/https URLs under open host policy', () => {
    expect(validateBrowserWorkbenchUrl('https://example.com', defaultPolicy)).toEqual({ allowed: true });
  });
});
