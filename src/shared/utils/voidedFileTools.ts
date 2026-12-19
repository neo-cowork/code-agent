// Presentation only. Never infer permission or path authority from this list.
export const voidedFileTools = [
  'append', 'write', 'edit', 'multiedit', 'notebookedit', 'visualedit', 'docedit',
  'excelautomate', 'xlwingsexecute', 'pdfautomate', 'pptedit', 'pdfcompress',
  'docxgenerate', 'excelgenerate', 'pdfgenerate', 'pptgenerate', 'chartgenerate',
  'mermaidexport', 'qrcodegenerate', 'screenshotpage', 'websearch', 'libraryadd',
  'memorywrite', 'skillcreate', 'findingswrite',
] as const;

export function voidedToolKey(name: string): string {
  return name.trim().toLowerCase().replace(/[-_]/g, '');
}
