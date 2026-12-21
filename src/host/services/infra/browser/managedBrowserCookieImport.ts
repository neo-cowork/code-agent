/**
 * ADR-041 — managed browser cookie apply / profile import / clear helpers.
 * Lives outside BrowserService to keep the god-file under max-lines.
 */
import type {
  BrowserCookieImportRequest,
  BrowserCookieImportResult,
  BrowserProfileDescriptor,
  ManagedBrowserAccountStateSummary,
} from '../../../../shared/contract/desktop';
import { listBrowserProfiles } from './browserProfileCatalog';
import { importBrowserProfileCookies } from './browserProfileImportService';
import type { BrowserService } from '../browserService';

export function listImportableBrowserProfiles(): BrowserProfileDescriptor[] {
  return listBrowserProfiles();
}

export async function importBrowserProfileCookiesViaService(
  service: BrowserService,
  request: BrowserCookieImportRequest,
): Promise<BrowserCookieImportResult> {
  return importBrowserProfileCookies(request, {
    applyCookies: (cookies) => service.dispatchSessionCommand({ op: 'applyCookies', cookies }),
  });
}

export async function clearManagedBrowserCookiesViaService(
  service: BrowserService,
): Promise<ManagedBrowserAccountStateSummary> {
  return service.dispatchSessionCommand({ op: 'clearCookies' });
}
