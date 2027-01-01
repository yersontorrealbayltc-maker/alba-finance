import type { DataQualityStatus, InflationObservation } from './types';

export interface InflationMonitorInput {
  periodStart: string;
  periodEnd: string;
  bcvStartRate: number;
  bcvEndRate: number;
  ipcStart: InflationObservation | null;
  ipcEnd: InflationObservation | null;
}

export interface InflationMonitorResult {
  periodStart: string;
  periodEnd: string;
  variacionBCVPercent: number;
  inflacionIPCPercent: number | null;
  brechaPercent: number | null;
  qualityStatus: DataQualityStatus;
  interpretation: string;
  riskAlert: string | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Strictly read-only monitor comparing official BCV exchange variation vs official IPC inflation.
 * Never mutates contracts, installments, or customer debts.
 */
export function evaluateInflationMonitor(input: InflationMonitorInput): InflationMonitorResult {
  const { periodStart, periodEnd, bcvStartRate, bcvEndRate, ipcStart, ipcEnd } = input;

  const variacionBCVPercent =
    Number.isFinite(bcvStartRate) && bcvStartRate > 0 && Number.isFinite(bcvEndRate)
      ? round2(((bcvEndRate - bcvStartRate) / bcvStartRate) * 100)
      : 0;

  const hasValidIpc =
    ipcStart !== null &&
    ipcEnd !== null &&
    typeof ipcStart.ipcIndex === 'number' &&
    ipcStart.ipcIndex > 0 &&
    typeof ipcEnd.ipcIndex === 'number' &&
    ipcEnd.ipcIndex > 0 &&
    ipcStart.qualityStatus !== 'PENDIENTE' &&
    ipcEnd.qualityStatus !== 'PENDIENTE' &&
    ipcStart.qualityStatus !== 'SIN_FUENTE' &&
    ipcEnd.qualityStatus !== 'SIN_FUENTE';

  if (!hasValidIpc) {
    return {
      periodStart,
      periodEnd,
      variacionBCVPercent,
      inflacionIPCPercent: null,
      brechaPercent: null,
      qualityStatus: 'PENDIENTE',
      interpretation:
        'Índice IPC oficial pendiente de publicación o carga para el período comparable. Monitoreo estrictamente de solo lectura.',
      riskAlert: null,
    };
  }

  const inflacionIPCPercent = round2(
    (((ipcEnd!.ipcIndex as number) - (ipcStart!.ipcIndex as number)) / (ipcStart!.ipcIndex as number)) * 100
  );
  const brechaPercent = round2(variacionBCVPercent - inflacionIPCPercent);

  const qualityStatus: DataQualityStatus =
    ipcStart!.qualityStatus === 'VERIFICADO' && ipcEnd!.qualityStatus === 'VERIFICADO'
      ? 'VERIFICADO'
      : 'DESACTUALIZADO';

  let interpretation: string;
  let riskAlert: string | null = null;

  if (brechaPercent < -3) {
    interpretation =
      'La inflación en VES superó la variación del tipo de cambio oficial BCV (apreciación real / inflación en USD).';
    riskAlert = `Alerta informativa: brecha real de ${brechaPercent}%. Evalúa costos operativos en futuras vigencias (no altera contratos activos).`;
  } else if (brechaPercent > 3) {
    interpretation =
      'El tipo de cambio oficial BCV avanzó por encima de la inflación IPC publicada en el período analizado.';
  } else {
    interpretation =
      'La variación del tipo de cambio oficial BCV y la inflación IPC se mantienen relativamente alineadas en el período.';
  }

  return {
    periodStart,
    periodEnd,
    variacionBCVPercent,
    inflacionIPCPercent,
    brechaPercent,
    qualityStatus,
    interpretation,
    riskAlert,
  };
}
