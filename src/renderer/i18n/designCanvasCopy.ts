// 设计画布界面文案（导出、导入、读文件、比例限制、重绘成本确认、幽灵文字占位等）。
// 独立域文件，避免拉长 zh.ts / en.ts / DesignCanvas.tsx。

const designCanvasZh = {
  ghostTextPlaceholder: '文字',
  closeErrorLabel: '关闭错误提示',
  annotCostConfirmWithEst: '用标注后的图重绘？按 BYOK 实际计费（{est}）',
  videoCostConfirmWithEst: '本次视频生成预计花费（{est} / {durationSec}s）',
  clearAnnotationsCount: '清除标注（{count}）',
  errCanvas2dUnavailable: 'exportAnnotatedPng: canvas 2d context 不可用',
  errMaskCanvasUnavailable: '无法创建 mask canvas 上下文',
  resizeInvalidDims: '原图宽高与目标比例须为正数',
  resizeTooNarrow:
    '这张图太窄，变成横版需要把宽度从 {baseDim}px 补到 {targetDim}px（约 {factor} 倍），超出能力',
  resizeTooFlat:
    '这张图太扁，变成竖版需要把高度从 {baseDim}px 补到 {targetDim}px（约 {factor} 倍），超出能力',
  importNoLocalPath: '这张图没有本地文件路径，无法放进画布',
  importNoDesignDir: '找不到设计工作目录',
  importFailed: '把图放进画布失败',
  importReadDimsFailed: '图已复制进画布，但读不回来量尺寸',
  errReadFileFailed: '读取文件失败',
  newSlideTitle: '新页面',
  untitledSlideTitle: '（未命名）',
  exportImageMissing: '图片导出失败，请确认原图仍在工作区后重试。',
  exportImageFailed: '图片导出失败，请稍后重试。',
  exportPdfMissing: 'PDF 导出失败，请确认原图仍在工作区后重试。',
  exportPdfFailed: 'PDF 导出失败，请稍后重试。',
  exportPdfFailedWithReason: 'PDF 导出失败：{reason}',
  exportPptxMissing: 'PPTX 导出失败，请确认画布中的原图仍在工作区后重试。',
  exportPptxFailed: 'PPTX 导出失败，请稍后重试。',
  exportPptxFailedWithReason: 'PPTX 导出失败：{reason}',
};

const designCanvasEn: typeof designCanvasZh = {
  ghostTextPlaceholder: 'Text',
  closeErrorLabel: 'Dismiss error',
  annotCostConfirmWithEst: 'Redraw with the annotated image? Billed to your BYOK key ({est})',
  videoCostConfirmWithEst: 'This video will cost approximately {est} ({durationSec}s)',
  clearAnnotationsCount: 'Clear marks ({count})',
  errCanvas2dUnavailable: 'Could not create a 2D canvas context to export the annotated image',
  errMaskCanvasUnavailable: 'Could not create a canvas context for the edit mask',
  resizeInvalidDims: 'Image dimensions and target aspect ratio must be positive numbers',
  resizeTooNarrow:
    'This image is too narrow for landscape — width would need to grow from {baseDim}px to {targetDim}px (about {factor}x), which exceeds the expand limit',
  resizeTooFlat:
    'This image is too wide for portrait — height would need to grow from {baseDim}px to {targetDim}px (about {factor}x), which exceeds the expand limit',
  importNoLocalPath: 'This image has no local file path and cannot be added to the canvas',
  importNoDesignDir: 'Could not find the design folder',
  importFailed: 'Failed to add the image to the canvas',
  importReadDimsFailed: 'The image was copied to the canvas, but its size could not be read',
  errReadFileFailed: 'Failed to read the file',
  newSlideTitle: 'New slide',
  untitledSlideTitle: '(Untitled)',
  exportImageMissing: 'Image export failed. Check that the original image is still in the project folder and try again.',
  exportImageFailed: 'Image export failed. Please try again later.',
  exportPdfMissing: 'PDF export failed. Check that the original image is still in the project folder and try again.',
  exportPdfFailed: 'PDF export failed. Please try again later.',
  exportPdfFailedWithReason: 'PDF export failed: {reason}',
  exportPptxMissing: 'PPTX export failed. Check that the original canvas images are still in the project folder and try again.',
  exportPptxFailed: 'PPTX export failed. Please try again later.',
  exportPptxFailedWithReason: 'PPTX export failed: {reason}',
};

export const designCanvasCopyZh = { designCanvas: designCanvasZh };
export const designCanvasCopyEn = { designCanvas: designCanvasEn };
