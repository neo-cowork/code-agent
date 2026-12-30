export interface CalibrationFileStat {
  file: string;
  bytes: number;
  width: number;
  height: number;
  maskedPixels: number;
}

export interface CalibrationValidationResult {
  ok: boolean;
  errors: string[];
  totalBytes: number;
  antiExampleCount: number;
  positiveControlCount: number;
  fileStats: CalibrationFileStat[];
}

export interface ValidateCalibrationGalleryOptions {
  galleryDir?: string;
  manifestPath?: string;
  rubricPath?: string;
}

export function validateCalibrationGallery(
  options?: ValidateCalibrationGalleryOptions,
): Promise<CalibrationValidationResult>;
