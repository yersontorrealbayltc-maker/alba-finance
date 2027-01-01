import { formatUsdCents } from './money';
import type { CreditInstallment, PaymentReport } from './types';

export interface ReminderEvaluationInput {
  installment: CreditInstallment;
  todayIso: string;
  confirmedReportsForInstallment: PaymentReport[];
  triggerOffsets?: readonly number[];
}

export interface ReminderEvaluationResult {
  shouldSend: boolean;
  stage: 'pre_due' | 'due_today' | 'overdue' | 'none';
  diffDays: number;
  reason: string;
  title?: string;
  body?: string;
}

const DEFAULT_TRIGGER_OFFSETS: readonly number[] = [-3, -1, 0, 3, 7];

/**
 * Evaluates whether a payment reminder should be sent for an installment on todayIso.
 * Guarantees paid installments or already-confirmed payments never emit reminders.
 */
export function evaluateInstallmentReminder(input: ReminderEvaluationInput): ReminderEvaluationResult {
  const {
    installment,
    todayIso,
    confirmedReportsForInstallment,
    triggerOffsets = DEFAULT_TRIGGER_OFFSETS,
  } = input;

  if (installment.status === 'pagada' || installment.remainingUsdCents <= 0) {
    return {
      shouldSend: false,
      stage: 'none',
      diffDays: 0,
      reason: 'La cuota ya se encuentra pagada.',
    };
  }

  const confirmedTotalUsdCents = confirmedReportsForInstallment
    .filter((r) => r.status === 'CONFIRMED')
    .reduce((sum, r) => sum + (r.confirmedUsdCents ?? r.expectedAmountUsdCents ?? 0), 0);

  if (confirmedTotalUsdCents >= installment.amountUsdCents) {
    return {
      shouldSend: false,
      stage: 'none',
      diffDays: 0,
      reason: 'La cuota ya cuenta con pagos confirmados que cubren el monto total.',
    };
  }

  const todayMs = new Date(`${todayIso.slice(0, 10)}T00:00:00Z`).getTime();
  const dueMs = new Date(`${installment.dueDate.slice(0, 10)}T00:00:00Z`).getTime();
  const diffDays = Math.round((todayMs - dueMs) / 86400000);

  if (!triggerOffsets.includes(diffDays)) {
    return {
      shouldSend: false,
      stage: 'none',
      diffDays,
      reason: 'Fuera de ventana de recordatorio programado.',
    };
  }

  const stage: ReminderEvaluationResult['stage'] =
    diffDays < 0 ? 'pre_due' : diffDays === 0 ? 'due_today' : 'overdue';

  const title =
    diffDays === -3
      ? 'Recordatorio: tu cuota vence en 3 días'
      : diffDays === -1
        ? 'Tu cuota vence mañana'
        : diffDays === 0
          ? 'Tu cuota vence hoy'
          : `Cuota con ${diffDays} días de retraso`;

  const body = `Cuota ${installment.installmentNumber}/${installment.totalInstallments} por ${formatUsdCents(
    installment.remainingUsdCents
  )} USD (vence ${installment.dueDate}).`;

  return {
    shouldSend: true,
    stage,
    diffDays,
    reason: 'Recordatorio programado activo.',
    title,
    body,
  };
}
