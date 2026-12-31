import type { DataQualityStatus, InflationObservation } from './types';

export interface InflationComparisonResult {
  periodStart: string;
  periodEnd: string;
  bcvStartRate: number;
  bcvEndRate: number;
  variacionBCVPercent: number;
  inflacionIPCPercent: number | null;
  brechaPercent: number | null;
  interpretation: string;
  qualityStatus: DataQualityStatus;
  riskAlert: string | null;
  monitorOnlyNotice: string;
}

/**
 * Inflation Monitor (STRICTLY READ-ONLY / MONITOR MODE).
 * NEVER modifies existing credit contracts, balances, or installments.
 * Formulas:
 *   variacionBCV = ((tasaFinal / tasaInicial) - 1) * 100
 *   inflacionIPC = ((ipcFinal / ipcInicial) - 1) * 100
 *   brecha       = variacionBCV - inflacionIPC
 */
export function evaluateInflationMonitor(params: {
  periodStart: string;
  periodEnd: string;
  bcvStartRate: number;
  bcvEndRate: number;
  ipcStart: InflationObservation | null;
  ipcEnd: InflationObservation | null;
}): InflationComparisonResult {
  const { periodStart, periodEnd, bcvStartRate, bcvEndRate, ipcStart, ipcEnd } = params;
  const monitorOnlyNotice =
    'Modo MONITOR solamente: estas métricas informan sobre riesgo económico futuro y jamás alteran deudas ya aceptadas.';

  if (!Number.isFinite(bcvStartRate) || bcvStartRate <= 0 || !Number.isFinite(bcvEndRate) || bcvEndRate <= 0) {
    return {
      periodStart,
      periodEnd,
      bcvStartRate,
      bcvEndRate,
      variacionBCVPercent: 0,
      inflacionIPCPercent: null,
      brechaPercent: null,
      interpretation: 'Sin serie BCV válida para comparar.',
      qualityStatus: 'SIN_FUENTE',
      riskAlert: null,
      monitorOnlyNotice,
    };
  }

  const variacionBCVPercent = Math.round(((bcvEndRate / bcvStartRate - 1) * 100) * 100) / 100;

  // Never interpolate or fabricate unpublished IPC data
  if (
    !ipcStart ||
    !ipcEnd ||
    ipcStart.ipcIndex === null ||
    ipcEnd.ipcIndex === null ||
    ipcStart.ipcIndex <= 0 ||
    ipcEnd.ipcIndex <= 0 ||
    ipcStart.qualityStatus === 'PENDIENTE' ||
    ipcEnd.qualityStatus === 'PENDIENTE'
  ) {
    return {
      periodStart,
      periodEnd,
      bcvStartRate,
      bcvEndRate,
      variacionBCVPercent,
      inflacionIPCPercent: null,
      brechaPercent: null,
      interpretation: 'Dato oficial de IPC pendiente / no disponible para el período seleccionado.',
      qualityStatus: 'PENDIENTE',
      riskAlert:
        Math.abs(variacionBCVPercent) >= 10
          ? `Alerta informativa: la tasa BCV varió ${variacionBCVPercent}% en el período (IPC oficial pendiente).`
          : null,
      monitorOnlyNotice,
    };
  }

  const inflacionIPCPercent = Math.round(((ipcEnd.ipcIndex / ipcStart.ipcIndex - 1) * 100) * 100) / 100;
  const brechaPercent = Math.round((variacionBCVPercent - inflacionIPCPercent) * 100) / 100;

  let interpretation = 'Variaciones similares entre BCV e IPC.';
  if (brechaPercent > 1) {
    interpretation = 'Brecha positiva: la tasa oficial BCV creció más que el IPC en el período.';
  } else if (brechaPercent < -1) {
    interpretation = 'Brecha negativa: el IPC creció más que la tasa oficial BCV (posible pérdida de poder adquisitivo en USD).';
  }

  const qualityStatus: DataQualityStatus =
    ipcStart.qualityStatus === 'DESACTUALIZADO' || ipcEnd.qualityStatus === 'DESACTUALIZADO'
      ? 'DESACTUALIZADO'
      : 'VERIFICADO';

  const riskAlert =
    brechaPercent <= -5
      ? `Alerta de riesgo económico: el IPC supera al BCV en ${Math.abs(brechaPercent)} puntos. Revisar condiciones para créditos futuros.`
      : null;

  return {
    periodStart,
    periodEnd,
    bcvStartRate,
    bcvEndRate,
    variacionBCVPercent,
    inflacionIPCPercent,
    brechaPercent,
    interpretation,
    qualityStatus,
    riskAlert,
    monitorOnlyNotice,
  };
}
