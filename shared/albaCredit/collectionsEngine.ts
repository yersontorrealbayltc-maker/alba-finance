import type { CreditInstallment, PaymentReport } from './types';

export type ReminderScheduleStage =
  | '3_DIAS_ANTES'
  | '1_DIA_ANTES'
  | 'DIA_VENCIMIENTO'
  | '3_DIAS_DESPUES'
  | '7_DIAS_DESPUES';

export interface ReminderEvaluation {
  shouldSend: boolean;
  stage: ReminderScheduleStage | null;
  reason: string;
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const from = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = new Date(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Evaluates whether a reminder should be sent for an installment on `todayIso`.
 * ALWAYS verifies that the installment is still unpaid and has no confirmed payment.
 */
export function evaluateInstallmentReminder(params: {
  installment: CreditInstallment;
  todayIso: string;
  confirmedReportsForInstallment: PaymentReport[];
}): ReminderEvaluation {
  const { installment, todayIso, confirmedReportsForInstallment } = params;

  if (installment.status === 'pagada' || installment.remainingUsdCents <= 0) {
    return {
      shouldSend: false,
      stage: null,
      reason: 'La cuota ya está pagada; no se envían recordatorios.',
    };
  }

  const hasFullConfirmed = confirmedReportsForInstallment.some((r) => r.status === 'CONFIRMED');
  if (hasFullConfirmed) {
    return {
      shouldSend: false,
      stage: null,
      reason: 'Existe un pago confirmado para esta cuota; recordatorio cancelado.',
    };
  }

  const daysUntil = diffCalendarDays(todayIso, installment.dueDate);
  if (daysUntil === 3) return { shouldSend: true, stage: '3_DIAS_ANTES', reason: 'Vence en 3 días' };
  if (daysUntil === 1) return { shouldSend: true, stage: '1_DIA_ANTES', reason: 'Vence mañana' };
  if (daysUntil === 0) return { shouldSend: true, stage: 'DIA_VENCIMIENTO', reason: 'Vence hoy' };
  if (daysUntil === -3) return { shouldSend: true, stage: '3_DIAS_DESPUES', reason: '3 días de retraso' };
  if (daysUntil === -7) return { shouldSend: true, stage: '7_DIAS_DESPUES', reason: '7 días de retraso' };

  return {
    shouldSend: false,
    stage: null,
    reason: 'Fuera de ventana programada de recordatorio.',
  };
}
