import React, { useState } from 'react';
import { addDoc, collection } from 'firebase/firestore';
import { CheckCircle2, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { formatMoney, roundMoney, todayIsoDate } from '../../utils/financeEngine';

export const ShiftClosingPanel: React.FC = () => {
  const { firebaseUser } = useAuth();
  const [cashUsd, setCashUsd] = useState('0');
  const [transferUsd, setTransferUsd] = useState('0');
  const [pagoMovilUsd, setPagoMovilUsd] = useState('0');
  const [otherUsd, setOtherUsd] = useState('0');
  const [expectedUsd, setExpectedUsd] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const totalReceived = roundMoney(
    (Number(cashUsd) || 0) +
      (Number(transferUsd) || 0) +
      (Number(pagoMovilUsd) || 0) +
      (Number(otherUsd) || 0)
  );
  const expectedVal = roundMoney(Number(expectedUsd) || 0);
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
      setMsg(`Cierre de turno guardado (${todayIsoDate()}). Total recibido: ${formatMoney(totalReceived)}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo guardar el cierre de turno.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-white">
          <ClipboardCheck className="h-5 w-5 text-orange-400" />
          Cierre de turno ({todayIsoDate()})
        </h2>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold tabular-nums ${
            difference === 0
              ? 'bg-emerald-500/15 text-emerald-300'
              : 'bg-amber-500/15 text-amber-300'
          }`}
        >
          Diferencia: {difference >= 0 ? '+' : ''}
          {formatMoney(difference)}
        </span>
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

      <div className="grid gap-3 sm:grid-cols-5">
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Efectivo ($)</label>
          <input type="number" step="0.01" min="0" value={cashUsd} onChange={(e) => setCashUsd(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white tabular-nums" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Transferencias ($)</label>
          <input type="number" step="0.01" min="0" value={transferUsd} onChange={(e) => setTransferUsd(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white tabular-nums" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Pago Móvil ($)</label>
          <input type="number" step="0.01" min="0" value={pagoMovilUsd} onChange={(e) => setPagoMovilUsd(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white tabular-nums" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Otros ($)</label>
          <input type="number" step="0.01" min="0" value={otherUsd} onChange={(e) => setOtherUsd(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white tabular-nums" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] text-orange-300">Total esperado ($)</label>
          <input type="number" step="0.01" min="0" value={expectedUsd} onChange={(e) => setExpectedUsd(e.target.value)} className="w-full rounded-xl border border-orange-500/40 bg-slate-950 px-3 py-2 text-xs text-white tabular-nums" />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <input
          type="text"
          maxLength={280}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Observaciones del cierre (opcional)..."
          className="flex-1 min-w-[220px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
        />
        <button
          type="submit"
          disabled={saving}
          className="rounded-xl bg-orange-500 px-5 py-2.5 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-50"
        >
          {saving ? 'Guardando...' : `Registrar cierre (${formatMoney(totalReceived)})`}
        </button>
      </div>
    </form>
  );
};
