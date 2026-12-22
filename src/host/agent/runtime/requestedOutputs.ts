export function requestedOutputs(request: string): string {
  const files = new Set(request.match(/[\p{L}\p{N}_-]+\.(?:mp4|mov|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx)\b/giu));
  if (files.size < 2) return '';
  return '\nReconcile the entire user request, including prior turns and any interrupted work. '
    + 'For each requested output (including originals requested for comparison), report a verified link or explicitly say missing, failed or pending. '
    + 'Do not count inputs as outputs. Check these filenames from the request: '
    + [...files].join(', ') + '.';
}
