import type { ToolCalibration } from '../tool-calibration';
import type { UsageCalibration } from '../usage-calibration';

export function calibrationReport(calibration?: UsageCalibration, tools?: ToolCalibration) {
  const usageRows = calibration?.records() ?? [];
  const toolRows = tools?.records() ?? [];
  const samples = usageRows.reduce((sum, row) => sum + row.samples, 0);
  const meanBiasPercent = usageRows.length
    ? Math.round(
        (usageRows.reduce((sum, row) => sum + Math.abs(row.biasPercent), 0) / usageRows.length) *
          10,
      ) / 10
    : undefined;
  const maxConfidence = usageRows.reduce((max, row) => Math.max(max, row.confidence), 0);
  const readyTools = toolRows.filter((row) => row.state === 'ready');
  const toolCalibrationTokens = readyTools.reduce((sum, row) => sum + (row.tokens ?? 0), 0);
  return {
    rows: usageRows.map((record) => {
      const { route: _, ...row } = record;
      return { kind: 'usage' as const, ...row };
    }),
    toolRows: toolRows.map((row) => ({ kind: 'tool' as const, ...row })),
    summary: {
      calibrationRoutes: usageRows.length,
      calibrationSamples: samples,
      ...(meanBiasPercent !== undefined && { meanAbsoluteBiasPercent: meanBiasPercent }),
      ...(usageRows.length > 0 && { maxCalibrationConfidence: maxConfidence }),
      ...(toolRows.length > 0 && {
        toolCalibrations: toolRows.length,
        toolCalibrationReady: readyTools.length,
        ...(readyTools.length > 0 && { toolCalibrationTokens }),
      }),
    },
  };
}
