import { checkSpreadsheetWrite, OpenSpreadsheet } from '../../../../packages/bridge/src/security/spreadsheetGuard';

export async function spreadsheetWriteFailure(file: string) {
  try {
    await checkSpreadsheetWrite(file);
  } catch (error) {
    if (!(error instanceof OpenSpreadsheet)) throw error;
    const { getHostUiLocale } = await import('../../config/hostUiLocale');
    const failure = error.failure(getHostUiLocale());
    return { ok: false as const, code: error.code, error: failure.error, userMessage: failure.error, meta: failure.metadata };
  }
}
