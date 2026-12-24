import type { UsageCalibration } from '../usage-calibration';

export function calibrationReport(calibration?: UsageCalibration) {
  const rows = calibration?.records() ?? [];
  const samples = rows.reduce((sum, row) => sum + row.samples, 0);
  const meanBiasPercent = rows.length
    ? Math.round(
        (rows.reduce((sum, row) => sum + Math.abs(row.biasPercent), 0) / rows.length) * 10,
      ) / 10
    : undefined;
  const maxConfidence = rows.reduce((max, row) => Math.max(max, row.confidence), 0);
  return {
    rows,
    summary: {
      calibrationRoutes: rows.length,
      calibrationSamples: samples,
      ...(meanBiasPercent !== undefined && { meanAbsoluteBiasPercent: meanBiasPercent }),
      ...(rows.length > 0 && { maxCalibrationConfidence: maxConfidence }),
    },
  };
}
