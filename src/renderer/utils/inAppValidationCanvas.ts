// The sandbox embeds this function's source, so it must be self-contained.
export function countNonblankCanvases(doc: Document): number {
  let count = 0;
  for (const canvas of Array.from(doc.querySelectorAll('canvas'))) {
    try {
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context || canvas.width <= 0 || canvas.height <= 0) continue;
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8 && data[i] + data[i + 1] + data[i + 2] > 28) {
          count += 1;
          break;
        }
      }
    } catch {
      // Skip unreadable canvases, including tainted ones.
    }
  }
  return count;
}
