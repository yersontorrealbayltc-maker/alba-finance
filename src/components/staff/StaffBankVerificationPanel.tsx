import React, { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { CheckCircle2, Eye, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { db } from '../../firebase';
import { albaCreditApi } from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import type { PaymentReport } from '../../../shared/albaCredit/types';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';

export const StaffBankVerificationPanel: React.FC = () => {
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [inspect, setInspect] = useState<PaymentReport | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'payment_reports'),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as PaymentReport)
          .filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW');
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setReports(list);
      },
      () => {}
    );
    return () => unsub();
  }, []);

  const handleConfirm = async (r: PaymentReport) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await albaCreditApi.confirmPaymentReport(r.id);
      setInspect(null);
      setMsg(`Pago bancario ref. ${r.referenceNumber} confirmado correctamente.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error confirmando pago.');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (r: PaymentReport) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await albaCreditApi.rejectPaymentReport(r.id, rejectReason);
      setInspect(null);
      setRejectReason('');
      setMsg(`Reporte ref. ${r.referenceNumber} rechazado con motivo registrado.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error rechazando reporte.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="flex items-center gap-2 text-base font-bold text-white">
        <ShieldCheck className="h-5 w-5 text-orange-400" />
        Verificaciones bancarias pendientes ({reports.length})
      </h2>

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

      {reports.length === 0 ? (
        <p className="text-xs text-slate-400">No hay transferencias bancarias pendientes de verificación.</p>
      ) : (
        <div className="space-y-2.5">
          {reports.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
            >
              <div>
                <p className="font-bold text-white">
                  {r.customerName} · Ref. {r.referenceNumber} ({r.originBank})
                </p>
                <p className="mt-0.5 text-slate-400">
                  Reportado: <strong className="text-orange-300">{formatVesCents(r.reportedAmountVesCents)}</strong> · Saldo:{' '}
                  {formatUsdCents(r.expectedAmountUsdCents)} @ BCV {r.appliedBcvRate.toFixed(4)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspect(r)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Revisar comprobante</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {inspect && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg space-y-4 rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-white">Verificar transferencia</h3>
              <button type="button" onClick={() => setInspect(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-1 text-xs text-slate-300">
              <p><strong>Cliente:</strong> {inspect.customerName}</p>
              <p><strong>Banco / Ref:</strong> {inspect.originBank} · {inspect.referenceNumber}</p>
              <p><strong>Monto:</strong> {formatVesCents(inspect.reportedAmountVesCents)} (Fecha: {formatShortDate(inspect.paymentDate)})</p>
            </div>
            {inspect.receiptImageDataUrl && (
              <img
                src={inspect.receiptImageDataUrl}
                alt="Comprobante"
                className="max-h-60 w-full rounded-2xl border border-slate-700 bg-slate-950 object-contain"
              />
            )}
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Motivo obligatorio si rechazas..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy || rejectReason.trim().length < 5}
                onClick={() => handleReject(inspect)}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-300 disabled:opacity-40"
              >
                Rechazar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleConfirm(inspect)}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                Confirmar abono
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
