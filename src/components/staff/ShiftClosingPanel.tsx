import React, { useCallback, useEffect, useState } from 'react';
import { addDoc, collection, onSnapshot, query, where } from 'firebase/firestore';
import { CheckCircle2, ClipboardCheck, History, RefreshCw, ShieldAlert } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { formatMoney, formatShortDate, roundMoney, todayIsoDate } from '../../utils/financeEngine';

interface ShiftClosingRecord {
  id: string;
  actorUid: string;
  actorEmail: string;
  date: string;
  cashUsd: number;
  transferUsd: number;
  pagoMovilUsd: number;
  otherUsd: number;
  expectedUsd: number;
  receivedUsd: number;
  differenceUsd: number;
  notes?: string;
  createdAt: string;
}

export const ShiftClosingPanel: React.FC = () => {
  const { firebaseUser } = useAuth();
  const [cashUsd, setCashUsd] = useState('0');
  const [transferUsd, setTransferUsd] = useState('0');
  const [pagoMovilUsd, setPagoMovilUsd] = useState('0');
  const [otherUsd, setOtherUsd] = useState('0');
  const [autoExpectedCents, setAutoExpectedCents] = useState<number>(0);
  const [expectedByMethod, setExpectedByMethod] = useState<Record<string, number>>({});
  const [loadingExpected, setLoadingExpected] = useState(false);
  const [notes, setNotes] = useState('');
  const [history, setHistory] = useState<ShiftClosingRecord[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadExpected = useCallback(async () => {
    setLoadingExpected(true);
    try {
      const res = await albaCreditApi.getCashierExpected(todayIsoDate());
      setAutoExpectedCents(res.totalExpectedCents);
      setExpectedByMethod(res.byMethod || {});
    } catch {
      // keep existing values if offline
    } finally {
      setLoadingExpected(false);
    }
  }, []);

  useEffect(() => {
    if (!firebaseUser) return;
    loadExpected();
    const q = query(collection(db, 'shift_closings'), where('actorUid', '==', firebaseUser.uid));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ShiftClosingRecord, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setHistory(list);
      },
      () => {}
    );
  }, [firebaseUser, loadExpected]);

  const totalReceived = roundMoney(
    (Number(cashUsd) || 0) +
      (Number(transferUsd) || 0) +
      (Number(pagoMovilUsd) || 0) +
      (Number(otherUsd) || 0)
  );
  const expectedVal = roundMoney(autoExpectedCents / 100);
  const difference = roundMoney(totalReceived - expectedVal);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSaving(true);
    setMsg(null);
    setErr(null);
    try {
      await addDoc(collection(db, 'shift_closings'), {
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
        date: todayIsoDate(),
        cashUsd: roundMoney(Number(cashUsd) || 0),
        transferUsd: roundMoney(Number(transferUsd) || 0),
        pagoMovilUsd: roundMoney(Number(pagoMovilUsd) || 0),
        otherUsd: roundMoney(Number(otherUsd) || 0),
        expectedUsd: expectedVal,
        receivedUsd: totalReceived,
        differenceUsd: difference,
        notes: notes.trim(),
        createdAt: new Date().toISOString(),
      });
      setNotes('');
      setMsg(`Cierre de turno guardado (${todayIsoDate()}). Contado: ${formatMoney(totalReceived)} · Esperado: ${formatMoney(expectedVal)}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo guardar el cierre de turno.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="space-y-4 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
            <ClipboardCheck className="h-5 w-5 text-[#f97316]" />
            Cierre de turno ({todayIsoDate()})
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadExpected}
              disabled={loadingExpected}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-[#1e293b] bg-[#090b10] px-2.5 text-[11px] font-bold text-[#94a3b8] hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingExpected ? 'animate-spin text-[#f97316]' : ''}`} />
              <span>Recalcular</span>
            </button>
            <span
              className={`rounded-full px-3 py-1 text-xs font-extrabold tabular-nums ${
                difference === 0
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              Diferencia: {difference >= 0 ? '+' : ''}
              {formatMoney(difference)}
            </span>
          </div>
        </div>

        {/* Esperado automático por método (calculado por el servidor) */}
        <div className="space-y-2 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4 text-xs tabular-nums">
          <div className="flex items-center justify-between">
            <span className="font-bold text-[#94a3b8]">Esperado automático hoy (sistema)</span>
            <strong className="text-base text-[#f97316]">{formatUsdCents(autoExpectedCents)}</strong>
          </div>
          {Object.keys(expectedByMethod).length === 0 ? (
            <p className="text-[11px] text-slate-500">Sin cobros confirmados hoy todavía.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3">
              {Object.entries(expectedByMethod).map(([method, cents]) => (
                <div key={method} className="rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 py-2">
                  <p className="truncate text-[10px] text-[#94a3b8]">{method}</p>
                  <p className="font-extrabold text-white">{formatUsdCents(cents)}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {msg && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>{msg}</span>
          </div>
        )}
        {err && (
          <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 text-rose-400" />
            <span>{err}</span>
          </div>
        )}

        <p className="text-xs font-semibold text-[#94a3b8]">Escribe solo lo contado en tu turno:</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">Efectivo contado ($)</label>
            <input type="number" step="0.01" min="0" value={cashUsd} onChange={(e) => setCashUsd(e.target.value)} className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#090b10] px-3 py-2 text-xs text-white tabular-nums" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">Transferencias ($)</label>
            <input type="number" step="0.01" min="0" value={transferUsd} onChange={(e) => setTransferUsd(e.target.value)} className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#090b10] px-3 py-2 text-xs text-white tabular-nums" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">Pago Móvil ($)</label>
            <input type="number" step="0.01" min="0" value={pagoMovilUsd} onChange={(e) => setPagoMovilUsd(e.target.value)} className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#090b10] px-3 py-2 text-xs text-white tabular-nums" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">Otros / Binance ($)</label>
            <input type="number" step="0.01" min="0" value={otherUsd} onChange={(e) => setOtherUsd(e.target.value)} className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#090b10] px-3 py-2 text-xs text-white tabular-nums" />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            type="text"
            maxLength={280}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Observaciones del cierre (opcional)..."
            className="min-h-[44px] flex-1 min-w-[220px] rounded-xl border border-slate-700 bg-[#090b10] px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            disabled={saving}
            className="min-h-[48px] rounded-[14px] bg-[#f97316] px-5 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-orange-400 disabled:opacity-50"
          >
            {saving ? 'Guardando...' : `Registrar cierre (${formatMoney(totalReceived)})`}
          </button>
        </div>
      </form>

      {history.length > 0 && (
        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
            <History className="h-4 w-4 text-orange-400" />
            Mis cierres de turno recientes ({history.length})
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                  <th className="pb-2 pr-3">Fecha</th>
                  <th className="pb-2 pr-3">Efectivo</th>
                  <th className="pb-2 pr-3">Transf. / PM</th>
                  <th className="pb-2 pr-3">Recibido</th>
                  <th className="pb-2 pr-3">Esperado</th>
                  <th className="pb-2 pr-3">Diferencia</th>
                  <th className="pb-2">Notas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {history.slice(0, 10).map((item) => (
                  <tr key={item.id} className="text-slate-200">
                    <td className="py-2 pr-3 font-semibold text-white">{formatShortDate(item.date)}</td>
                    <td className="py-2 pr-3">{formatMoney(item.cashUsd)}</td>
                    <td className="py-2 pr-3">{formatMoney(roundMoney(item.transferUsd + item.pagoMovilUsd))}</td>
                    <td className="py-2 pr-3 font-bold text-emerald-300">{formatMoney(item.receivedUsd)}</td>
                    <td className="py-2 pr-3 text-slate-300">{formatMoney(item.expectedUsd)}</td>
                    <td
                      className={`py-2 pr-3 font-bold ${
                        item.differenceUsd === 0
                          ? 'text-emerald-400'
                          : item.differenceUsd > 0
                            ? 'text-sky-300'
                            : 'text-rose-400'
                      }`}
                    >
                      {item.differenceUsd >= 0 ? '+' : ''}
                      {formatMoney(item.differenceUsd)}
                    </td>
                    <td className="py-2 text-[11px] text-slate-400">{item.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
