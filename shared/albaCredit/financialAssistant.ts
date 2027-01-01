import type { CreditInstallment } from './types';
import { formatUsdCents } from './money';

export interface MonthlyCashflowProjection {
  month: string; // YYYY-MM
  expectedInstallmentCents: number;
  installmentCount: number;
}

export interface FinancialAssistantAnswer {
  question: string;
  answer: string;
  breakdown: string[];
  disclaimer: string;
}

/**
 * Projects future expected inflows from unpaid installments strictly separated from received cash.
 */
export function buildCashflowForecast(installments: CreditInstallment[]): MonthlyCashflowProjection[] {
  const map: Record<string, { cents: number; count: number }> = {};
  for (const inst of installments) {
    if (inst.status === 'pagada' || inst.remainingUsdCents <= 0) continue;
    if (!map[inst.dueMonth]) map[inst.dueMonth] = { cents: 0, count: 0 };
    map[inst.dueMonth].cents += inst.remainingUsdCents;
    map[inst.dueMonth].count += 1;
  }
  return Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({
      month,
      expectedInstallmentCents: v.cents,
      installmentCount: v.count,
    }));
}

/**
 * Read-only intelligent financial assistant querying real Alba Finance & Alba Credit data.
 * NEVER approves payments, modifies debts, or invents figures.
 */
export function answerFinancialQuestion(params: {
  question: string;
  todayIso: string;
  realCashCents: number;
  monthIncomeCents: number;
  monthExpensesCents: number;
  fiadoReceivableCents: number;
  creditReceivableCents: number;
  recoveredThisMonthCents: number;
  overdueClients: { name: string; debtCents: number; overdueDays: number }[];
  installments: CreditInstallment[];
  topExpenseCategories: { category: string; cents: number }[];
}): FinancialAssistantAnswer {
  const q = params.question.trim().toLowerCase();
  const disclaimer =
    'Respuesta calculada sobre datos reales en solo lectura. Este asistente no aprueba pagos ni modifica deudas.';

  const totalReceivable = params.fiadoReceivableCents + params.creditReceivableCents;

  if (q.includes('cobrar') || q.includes('deben') || q.includes('cartera')) {
    return {
      question: params.question,
      answer: `Total por cobrar: ${formatUsdCents(totalReceivable)} (no contabilizado como efectivo en caja).`,
      breakdown: [
        `Cartera Alba Credit (cuotas pendientes): ${formatUsdCents(params.creditReceivableCents)}`,
        `Fiados tradicionales pendientes: ${formatUsdCents(params.fiadoReceivableCents)}`,
        `Efectivo real disponible en caja: ${formatUsdCents(params.realCashCents)}`,
      ],
      disclaimer,
    };
  }

  if (q.includes('recupera') || q.includes('cobrado') || q.includes('mes')) {
    return {
      question: params.question,
      answer: `Recuperado este mes: ${formatUsdCents(params.recoveredThisMonthCents)}. Ingresos reales totales del mes: ${formatUsdCents(params.monthIncomeCents)}.`,
      breakdown: [
        `Pagos de fiados/cuotas confirmados este mes: ${formatUsdCents(params.recoveredThisMonthCents)}`,
        `Ingresos reales cobrados del mes: ${formatUsdCents(params.monthIncomeCents)}`,
        `Gastos pagados del mes: ${formatUsdCents(params.monthExpensesCents)}`,
      ],
      disclaimer,
    };
  }

  if (q.includes('atrasad') || q.includes('moros') || q.includes('vencid')) {
    if (params.overdueClients.length === 0) {
      return {
        question: params.question,
        answer: 'Actualmente no hay clientes con deudas vencidas.',
        breakdown: ['Clientes vencidos: 0', `Total por cobrar al día: ${formatUsdCents(totalReceivable)}`],
        disclaimer,
      };
    }
    return {
      question: params.question,
      answer: `Hay ${params.overdueClients.length} cliente(s) con retraso activo.`,
      breakdown: params.overdueClients
        .slice(0, 8)
        .map((c) => `${c.name}: ${formatUsdCents(c.debtCents)} (${c.overdueDays} días de retraso)`),
      disclaimer,
    };
  }

  if (q.includes('semana') || q.includes('próxim') || q.includes('proxim') || q.includes('vence')) {
    const todayMs = new Date(`${params.todayIso}T00:00:00Z`).getTime();
    const next7Ms = todayMs + 7 * 86400000;
    const upcoming = params.installments.filter((i) => {
      if (i.status === 'pagada' || i.remainingUsdCents <= 0) return false;
      const dueMs = new Date(`${i.dueDate}T00:00:00Z`).getTime();
      return dueMs >= todayMs && dueMs <= next7Ms;
    });
    const sumCents = upcoming.reduce((s, i) => s + i.remainingUsdCents, 0);
    return {
      question: params.question,
      answer: `En los próximos 7 días vencen ${upcoming.length} cuota(s) por un total proyectado de ${formatUsdCents(sumCents)}.`,
      breakdown:
        upcoming.length === 0
          ? ['Sin cuotas con vencimiento en los próximos 7 días.']
          : upcoming
              .slice(0, 8)
              .map((i) => `Cuota ${i.installmentNumber}/${i.totalInstallments} (${i.dueDate}): ${formatUsdCents(i.remainingUsdCents)}`),
      disclaimer,
    };
  }

  if (q.includes('gasto')) {
    const top = params.topExpenseCategories.slice(0, 5);
    return {
      question: params.question,
      answer: `Los gastos pagados del mes suman ${formatUsdCents(params.monthExpensesCents)}.`,
      breakdown:
        top.length === 0
          ? ['No hay gastos registrados todavía.']
          : top.map((c) => `${c.category}: ${formatUsdCents(c.cents)}`),
      disclaimer,
    };
  }

  if (q.includes('caja') || q.includes('ingres')) {
    return {
      question: params.question,
      answer: `Caja real disponible: ${formatUsdCents(params.realCashCents)}. Ingresos cobrados del mes: ${formatUsdCents(params.monthIncomeCents)}.`,
      breakdown: [
        `Ingresos reales del mes: ${formatUsdCents(params.monthIncomeCents)}`,
        `Gastos pagados del mes: ${formatUsdCents(params.monthExpensesCents)}`,
        `Ganancia operativa mensual: ${formatUsdCents(params.monthIncomeCents - params.monthExpensesCents)}`,
      ],
      disclaimer,
    };
  }

  return {
    question: params.question,
    answer: `Resumen rápido — Caja real: ${formatUsdCents(params.realCashCents)} · Por cobrar: ${formatUsdCents(totalReceivable)} · Ingresos mes: ${formatUsdCents(params.monthIncomeCents)} · Gastos mes: ${formatUsdCents(params.monthExpensesCents)}.`,
    breakdown: [
      `Clientes atrasados: ${params.overdueClients.length}`,
      `Recuperado este mes: ${formatUsdCents(params.recoveredThisMonthCents)}`,
      'Prueba preguntar por: "por cobrar", "recuperado este mes", "clientes atrasados", "cuotas próxima semana", "caja" o "gastos".',
    ],
    disclaimer,
  };
}
