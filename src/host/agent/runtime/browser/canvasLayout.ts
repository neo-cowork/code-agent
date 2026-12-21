interface CanvasLayoutMetrics {
  width: number;
  height: number;
  visibleRatio: number;
  internalWidth?: number;
  internalHeight?: number;
}

export function isPrimaryGameCanvasUndersizedForViewport(
  canvases: CanvasLayoutMetrics[],
  viewport: { width: number; height: number },
): boolean {
  if (viewport.width < 1440 || viewport.height < 800 || canvases.length === 0) return false;
  const primaryCanvas = canvases
    .filter((canvas) => canvas.width >= 16 && canvas.height >= 16 && canvas.visibleRatio >= 0.82)
    .sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
  if (!primaryCanvas) return false;

  const widthRatio = primaryCanvas.width / viewport.width;
  const heightRatio = primaryCanvas.height / viewport.height;
  return widthRatio < 0.5 && heightRatio < 0.65;
}

export function hasGameCanvasAspectRatioMismatch(canvases: CanvasLayoutMetrics[]): boolean {
  return canvases.some((canvas) => {
    if (
      canvas.width < 16
      || canvas.height < 16
      || canvas.visibleRatio < 0.82
      || !canvas.internalWidth
      || !canvas.internalHeight
      || canvas.internalWidth < 16
      || canvas.internalHeight < 16
    ) {
      return false;
    }
    const renderedAspect = canvas.width / canvas.height;
    const internalAspect = canvas.internalWidth / canvas.internalHeight;
    const driftRatio = Math.abs(renderedAspect - internalAspect) / internalAspect;
    return driftRatio > 0.12;
  });
}
