import React, { useMemo, useState } from 'react';
import { Bot, Download, Send, Sparkles, TrendingUp } from 'lucide-react';
import type { FiadoAccount, FinanceLedgerEntry, UserProfile } from '../../types';
import type { CreditInstallment } from '../../../shared/albaCredit/types';
import {
  answerFinancialQuestion,
  buildCashflowForecast,
  type FinancialAssistantAnswer,
} from '../../../shared/albaCredit/financialAssistant';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { downloadCsv } from '../../utils/csvExport';
import { todayIsoDate } from '../../utils/financeEngine';

interface Props {
  realCashCents: number;
  monthIncomeCents: number;
  monthExpensesCents: number;
  fiadoReceivableCents: number;
  recoveredThisMonthCents: number;
  overdueClients: { name: string; debtCents: number; overdueDays: number }[];
  installments: CreditInstallment[];
  ledger: FinanceLedgerEntry[];
  accounts: FiadoAccount[];
  users: UserProfile[];
  topExpenseCategories: { category: string; cents: number }[];
}

const QUICK_PROMPTS = [
  '¿Cuánto tenemos por cobrar?',
  '¿Cuánto recuperamos este mes?',
  '¿Cuáles clientes están atrasados?',
  '¿Qué cuotas vencen la próxima semana?',
  '¿Cuánto ingresó en caja?',
  '¿Qué gastos aumentaron?',
];

export const FinancialAssistantCard: React.FC<Props> = (props) => {
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<FinancialAssistantAnswer | null>(null);

  const creditReceivableCents = useMemo(
    () =>
      props.installments
        .filter((i) => i.status !== 'pagada' && i.remainingUsdCents > 0)
        .reduce((s, i) => s + i.remainingUsdCents, 0),
    [props.installments]
  );

  const forecast = useMemo(() => buildCashflowForecast(props.installments), [props.installments]);

  const ask = (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    setQuestion(clean);
    setResult(
      answerFinancialQuestion({
        question: clean,
        todayIso: todayIsoDate(),
        realCashCents: props.realCashCents,
        monthIncomeCents: props.monthIncomeCents,
        monthExpensesCents: props.monthExpensesCents,
        fiadoReceivableCents: props.fiadoReceivableCents,
        creditReceivableCents,
        recoveredThisMonthCents: props.recoveredThisMonthCents,
        overdueClients: props.overdueClients,
        installments: props.installments,
        topExpenseCategories: props.topExpenseCategories,
      })
    );
  };

  const exportClientsCsv = () => {
    downloadCsv(
      `alba-clientes-${todayIsoDate()}.csv`,
      ['Nombre', 'Correo', 'Teléfono', 'Cédula', 'Rol', 'KYC'],
      props.users.map((u) => [u.fullName, u.email, u.phone, u.idNumber, u.role, u.verificationStatus])
    );
  };

  const exportLedgerCsv = () => {
    downloadCsv(
      `alba-movimientos-caja-${todayIsoDate()}.csv`,
      ['Fecha', 'Tipo', 'Categoría', 'Descripción', 'Estado', 'Monto USD'],
      props.ledger.map((e) => [e.date, e.kind, e.category, e.description, e.status, e.amount.toFixed(2)])
    );
  };

  const exportReceivablesCsv = () => {
    downloadCsv(
      `alba-cuentas-por-cobrar-${todayIsoDate()}.csv`,
      ['Cliente', 'Teléfono', 'Nivel', 'Límite USD', 'Deuda USD', 'Disponible USD', 'Vencimiento'],
      props.accounts.map((a) => [
        a.customerName,
        a.customerPhone,
        a.reliabilityLevel,
        a.creditLimit.toFixed(2),
        a.currentDebt.toFixed(2),
        a.availableCredit.toFixed(2),
        a.paymentDueDate || '',
      ])
    );
  };

  return (
    <div className="space-y-6">
      {/* Intelligent Read-Only Financial Assistant */}
      <section className="space-y-4 rounded-3xl border border-orange-500/30 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Bot className="h-4 w-4 text-orange-400" />
            Asistente Financiero Inteligente (Solo lectura · Datos reales)
          </h2>
          <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2.5 py-0.5 text-[10px] font-bold text-orange-300">
            <Sparkles className="h-3 w-3" />
            Owner Only
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => ask(p)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-orange-500 hover:text-white"
            >
              {p}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Pregunta sobre caja, por cobrar, atrasados, cuotas o gastos..."
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Consultar</span>
          </button>
        </form>

        {result && (
          <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4 text-xs space-y-2">
            <p className="font-bold text-white">{result.answer}</p>
            <ul className="space-y-1 text-slate-300">
              {result.breakdown.map((line) => (
                <li key={line}>• {line}</li>
              ))}
            </ul>
            <p className="text-[10px] text-slate-500">{result.disclaimer}</p>
          </div>
        )}
      </section>

      {/* Cashflow Forecast + CSV Exports */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <TrendingUp className="h-4 w-4 text-emerald-400" />
            Previsión financiera (Cuotas proyectadas vs. Caja real)
          </h3>
          <p className="mt-1 text-[11px] text-slate-400">
            Proyección de entradas futuras basadas en cuotas impagas (NO es dinero recibido).
          </p>
          {forecast.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">Sin cuotas futuras pendientes.</p>
          ) : (
            <div className="mt-3 space-y-2">
              {forecast.map((f) => (
                <div key={f.month} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-200">
                    Mes {f.month} ({f.installmentCount} cuota{f.installmentCount === 1 ? '' : 's'})
                  </span>
                  <span className="font-extrabold text-orange-300 tabular-nums">
                    {formatUsdCents(f.expectedInstallmentCents)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Download className="h-4 w-4 text-orange-400" />
            Exportación de reportes (CSV)
          </h3>
          <p className="mt-1 text-[11px] text-slate-400">
            Descarga datos autorizados en formato compatible con Excel / Google Sheets.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={exportClientsCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-bold text-white hover:border-orange-500"
            >
              <Download className="h-3.5 w-3.5 text-orange-400" />
              <span>Exportar clientes</span>
            </button>
            <button
              type="button"
              onClick={exportLedgerCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-bold text-white hover:border-orange-500"
            >
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              <span>Exportar movimientos de caja</span>
            </button>
            <button
              type="button"
              onClick={exportReceivablesCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-bold text-white hover:border-orange-500"
            >
              <Download className="h-3.5 w-3.5 text-amber-400" />
              <span>Exportar cuentas por cobrar</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
