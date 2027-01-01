import React, { useEffect, useMemo, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Eye,
  RefreshCw,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { addDaysIso, computePeriodKey, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import type { UserProfile } from '../../types';
import {
  INFLACION_MENSUAL_BCV,
  SERVICE_CASH_PRICES_CENTS,
  SIMULATION_DEFAULT_RULE_VERSION,
  type BankAccountConfig,
  type BcvRateRecord,
  type CreditContract,
  type CreditRuleVersion,
  type DoubleLedgerEntry,
  type InflationObservation,
  type PaymentReport,
  type ServiceModality,
} from '../../../shared/albaCredit/types';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { computeInstallmentSurchargeBps, previewCreditPlan } from '../../../shared/albaCredit/installmentEngine';
import { calcularCalendarioPagos, parseIsoToUtcNoon } from '../../../shared/albaCredit/smartCalendarEngine';
import { evaluateInflationMonitor } from '../../../shared/albaCredit/inflationMonitor';
import { summarizeDoubleLedger } from '../../../shared/albaCredit/paymentVerificationEngine';
import { Client360AndRequestsSection } from './Client360AndRequestsSection';

export const AlbaCreditAdminPanel: React.FC = () => {
  const { firebaseUser } = useAuth();
  const [clients, setClients] = useState<UserProfile[]>([]);
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [contracts, setContracts] = useState<CreditContract[]>([]);
  const [bcvRates, setBcvRates] = useState<BcvRateRecord[]>([]);
  const [ipcSeries, setIpcSeries] = useState<InflationObservation[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountConfig[]>([]);
  const [doubleLedger, setDoubleLedger] = useState<DoubleLedgerEntry[]>([]);
  const [rules, setRules] = useState<CreditRuleVersion>(SIMULATION_DEFAULT_RULE_VERSION);

  // Originate credit form state
  const [origCustomerId, setOrigCustomerId] = useState('');
  const [origModality, setOrigModality] = useState<ServiceModality>('mensualidad');
  const [origPeriodKey, setOrigPeriodKey] = useState(computePeriodKey('mensualidad'));
  const [origCount, setOrigCount] = useState(3);
  const [origDueDates, setOrigDueDates] = useState<string[]>([
    addDaysIso(todayIsoDate(), 10),
    addDaysIso(todayIsoDate(), 40),
    addDaysIso(todayIsoDate(), 70),
  ]);

  // Sub-forms
  const [manualBcv, setManualBcv] = useState('');
  const [manualBcvDate, setManualBcvDate] = useState(todayIsoDate());
  const [secondaryBcv, setSecondaryBcv] = useState('');

  const [bankName, setBankName] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [taxId, setTaxId] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountType, setAccountType] = useState<'pago_movil' | 'corriente' | 'ahorro'>('pago_movil');
  const [bankInstructions, setBankInstructions] = useState('');

  const [ipcPeriod, setIpcPeriod] = useState(todayIsoDate().slice(0, 7));
  const [ipcIndex, setIpcIndex] = useState('');
  const [ipcSource, setIpcSource] = useState('BCV · Índice Nacional de Precios al Consumidor (INPC)');

  const [reportStatusFilter, setReportStatusFilter] = useState<'PENDING' | 'CONFIRMED' | 'PARTIAL' | 'REJECTED'>('PENDING');
  const [inspectReceipt, setInspectReceipt] = useState<PaymentReport | null>(null);
  const [partialConfirmUsd, setPartialConfirmUsd] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [reverseTarget, setReverseTarget] = useState<PaymentReport | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    unsubs.push(
      onSnapshot(collection(db, 'users'), (snap) => {
        setClients(snap.docs.map((d) => d.data() as UserProfile).filter((u) => u.role === 'client'));
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'payment_reports'), (snap) => {
        const list = snap.docs.map((d) => d.data() as PaymentReport);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setReports(list);
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'credit_contracts'), (snap) => {
        setContracts(snap.docs.map((d) => d.data() as CreditContract));
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'bcv_rates'), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BcvRateRecord, 'id'>) }));
        list.sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt));
        setBcvRates(list);
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'inflation_series'), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InflationObservation, 'id'>) }));
        list.sort((a, b) => a.period.localeCompare(b.period));
        setIpcSeries(list);
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'bank_accounts'), (snap) => {
        setBankAccounts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankAccountConfig, 'id'>) })));
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'finance_double_ledger'), (snap) => {
        setDoubleLedger(snap.docs.map((d) => d.data() as DoubleLedgerEntry));
      })
    );
    unsubs.push(
      onSnapshot(doc(db, 'credit_rule_versions', 'active'), (snap) => {
        if (snap.exists()) setRules({ ...SIMULATION_DEFAULT_RULE_VERSION, ...(snap.data() as CreditRuleVersion) });
      })
    );
    return () => unsubs.forEach((u) => u());
  }, []);

  const ledgerSummary = useMemo(() => summarizeDoubleLedger(doubleLedger), [doubleLedger]);
  const pendingReports = useMemo(() => reports.filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW'), [reports]);

  const inflationResult = useMemo(() => {
    const validBcv = bcvRates.filter((r) => r.verificationStatus === 'VERIFICADO' && r.rate > 0);
    if (validBcv.length < 2) return null;
    const oldest = validBcv[validBcv.length - 1];
    const newest = validBcv[0];
    const ipcStart = ipcSeries.length >= 2 ? ipcSeries[0] : null;
    const ipcEnd = ipcSeries.length >= 2 ? ipcSeries[ipcSeries.length - 1] : null;
    return evaluateInflationMonitor({
      periodStart: oldest.effectiveDate,
      periodEnd: newest.effectiveDate,
      bcvStartRate: oldest.rate,
      bcvEndRate: newest.rate,
      ipcStart,
      ipcEnd,
    });
  }, [bcvRates, ipcSeries]);

  const handleSyncBcvAuto = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await albaCreditApi.syncBcvRate();
      setMsg('Tasa oficial BCV sincronizada y registrada en el histórico inmutable.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error consultando BCV.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveManualBcv = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await albaCreditApi.syncBcvRate({
        manualRate: Number(manualBcv),
        effectiveDate: manualBcvDate,
        secondarySourceRate: secondaryBcv ? Number(secondaryBcv) : undefined,
      });
      setManualBcv('');
      setSecondaryBcv('');
      setMsg('Tasa BCV oficial registrada con hash de evidencia.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo registrar la tasa.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBankAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setBusy(true);
    setErr(null);
    try {
      await addDoc(collection(db, 'bank_accounts'), {
        bankName: bankName.trim(),
        accountHolder: accountHolder.trim(),
        taxOrPersonalId: taxId.trim(),
        accountNumberOrPhone: accountNumber.trim(),
        accountType,
        currency: 'VES',
        instructions: bankInstructions.trim(),
        active: true,
        updatedBy: firebaseUser.uid,
        updatedAt: new Date().toISOString(),
      });
      setBankName('');
      setAccountHolder('');
      setTaxId('');
      setAccountNumber('');
      setBankInstructions('');
      setMsg('Cuenta bancaria receptora guardada.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error guardando datos bancarios.');
    } finally {
      setBusy(false);
    }
  };

  const handleOriginateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!origCustomerId) {
      setErr('Selecciona un cliente para originar el contrato.');
      return;
    }
    const surcharge = computeInstallmentSurchargeBps(origCount, rules);
    const activeDates = calcularCalendarioPagos({
      fechaSolicitud: parseIsoToUtcNoon(todayIsoDate()),
      cuotas: (origCount <= 1 ? 1 : origCount === 2 ? 2 : 3) as 1 | 2 | 3,
      montoPrincipal: SERVICE_CASH_PRICES_CENTS[origModality] / 100,
      recargoPorcentaje: surcharge.feeBps / 10000,
    }).fechasPagoIso;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await albaCreditApi.originateContract({
        customerId: origCustomerId,
        serviceModality: origModality,
        servicePeriodKey: origPeriodKey.trim(),
        cashPriceCents: SERVICE_CASH_PRICES_CENTS[origModality],
        installmentCount: origCount,
        dueDates: activeDates,
        acceptedByCustomerAt: new Date().toISOString(),
        idempotencyKey: `${origCustomerId}_${origPeriodKey.trim()}_${Date.now()}`,
      });
      setMsg('Contrato Alba Credit originado atómicamente con cuotas y ledger registrados.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo originar el contrato.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReport = async (rep: PaymentReport) => {
    setBusy(true);
    setErr(null);
    try {
      const customCents =
        partialConfirmUsd.trim() !== '' ? Math.round(Number(partialConfirmUsd) * 100) : undefined;
      await albaCreditApi.confirmPaymentReport(rep.id, customCents);
      setInspectReceipt(null);
      setPartialConfirmUsd('');
      setMsg(`Pago ${rep.referenceNumber} confirmado. Efectivo registrado en ledger y saldo actualizado.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error confirmando pago.');
    } finally {
      setBusy(false);
    }
  };

  const handleRejectReport = async (rep: PaymentReport) => {
    setBusy(true);
    setErr(null);
    try {
      await albaCreditApi.rejectPaymentReport(rep.id, rejectReason);
      setInspectReceipt(null);
      setRejectReason('');
      setMsg(`Reporte ${rep.referenceNumber} rechazado con motivo registrado.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error rechazando reporte.');
    } finally {
      setBusy(false);
    }
  };

  const handleReverseReport = async (rep: PaymentReport) => {
    if (reverseReason.trim().length < 5) {
      setErr('Indica un motivo de reverso de al menos 5 caracteres.');
      return;
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await albaCreditApi.reversePaymentReport(rep.id, reverseReason.trim());
      setReverseTarget(null);
      setReverseReason('');
      setMsg(`Pago ${rep.referenceNumber} reversado con asiento compensatorio en ledger y saldos restaurados.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo reversar el pago.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setBusy(true);
    setErr(null);
    try {
      const versionId = `v-${Date.now()}`;
      const payload: CreditRuleVersion = {
        ...rules,
        versionId,
        updatedBy: firebaseUser.uid,
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'credit_rule_versions', 'active'), payload);
      await setDoc(doc(db, 'credit_rule_versions', versionId), payload);
      setMsg(`Reglas versionadas guardadas (${versionId}). Los contratos históricos permanecen intactos.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error guardando reglas.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveIpc = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(ipcIndex);
    if (!Number.isFinite(val) || val <= 0) return;
    await addDoc(collection(db, 'inflation_series'), {
      period: ipcPeriod,
      ipcIndex: val,
      source: ipcSource,
      methodology: 'Serie oficial mensual INPC',
      publishedAt: new Date().toISOString(),
      fetchedAt: new Date().toISOString(),
      qualityStatus: 'VERIFICADO',
    });
    setIpcIndex('');
    setMsg(`Observación oficial de IPC (${ipcPeriod}) registrada.`);
  };

  const activePrincipalRemaining = contracts.reduce((s, c) => s + (c.remainingUsdCents || 0), 0);

  return (
    <div className="space-y-6">
      {msg && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>{msg}</span>
        </div>
      )}
      {err && (
        <div role="alert" className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 text-rose-400" />
          <span>{err}</span>
        </div>
      )}

      {/* Portfolio & Double Ledger Separation KPIs */}
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <p className="text-xs text-emerald-300">Efectivo confirmado (Ledger)</p>
          <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">
            {formatUsdCents(ledgerSummary.confirmedCashUsdCents)}
          </p>
          <p className="mt-0.5 text-[11px] text-emerald-200/70">Solo abonos verificados en banco</p>
        </div>
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
          <p className="text-xs text-amber-300">Pagos por verificar ({pendingReports.length})</p>
          <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">
            {formatUsdCents(ledgerSummary.pendingReportedUsdCents)}
          </p>
          <p className="mt-0.5 text-[11px] text-amber-200/70">NO contabilizados como efectivo</p>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Cartera financiada pendiente</p>
          <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">
            {formatUsdCents(activePrincipalRemaining)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Cargos financiamiento originados</p>
          <p className="mt-1 text-2xl font-extrabold text-orange-300 tabular-nums">
            {formatUsdCents(ledgerSummary.totalFinancingFeesCents)}
          </p>
        </div>
      </div>

      {/* Solicitudes pendientes + Ficha 360° de clientes */}
      <Client360AndRequestsSection clients={clients} contracts={contracts} reports={reports} />

      {/* Bank Payment Verification Queue & Status Tabs */}
      <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <ShieldCheck className="h-4 w-4 text-orange-400" />
            Verificación y control de pagos bancarios
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'PENDING', label: `Pendientes (${pendingReports.length})` },
                { id: 'CONFIRMED', label: `Confirmados (${reports.filter((r) => r.status === 'CONFIRMED').length})` },
                { id: 'PARTIAL', label: `Parciales (${reports.filter((r) => r.status === 'PARTIAL').length})` },
                { id: 'REJECTED', label: `Rechazados (${reports.filter((r) => r.status === 'REJECTED').length})` },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setReportStatusFilter(st.id)}
                className={`rounded-xl px-3 py-1 text-[11px] font-bold transition ${
                  reportStatusFilter === st.id
                    ? 'bg-orange-500 text-slate-950'
                    : 'border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
        {(() => {
          const filtered =
            reportStatusFilter === 'PENDING'
              ? pendingReports
              : reports.filter((r) => r.status === reportStatusFilter);
          if (filtered.length === 0) {
            return <p className="text-xs text-slate-400">No hay pagos en esta categoría.</p>;
          }
          return (
            <div className="space-y-2.5">
              {filtered.slice(0, 20).map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                >
                  <div>
                    <p className="font-bold text-white">
                      {r.customerName} · Ref. {r.referenceNumber} ({r.originBank})
                    </p>
                    <p className="mt-0.5 text-slate-400">
                      Reportado: <strong className="text-orange-300">{formatVesCents(r.reportedAmountVesCents)}</strong> · Esperado:{' '}
                      {formatVesCents(r.expectedAmountVesCents)} ({formatUsdCents(r.expectedAmountUsdCents)} @ BCV {r.appliedBcvRate})
                    </p>
                    {r.rejectionReason && (
                      <p className="mt-0.5 text-[11px] text-rose-300">Motivo: {r.rejectionReason}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {(r.status === 'PENDING' || r.status === 'IN_REVIEW') && (
                      <button
                        type="button"
                        onClick={() => setInspectReceipt(r)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Verificar comprobante</span>
                      </button>
                    )}
                    {(r.status === 'CONFIRMED' || r.status === 'PARTIAL') && (
                      <button
                        type="button"
                        onClick={() => {
                          setReverseTarget(r);
                          setReverseReason('');
                        }}
                        className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-bold text-rose-300 hover:bg-rose-500/20"
                      >
                        Reversar (asiento compensatorio)
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          );
        })()}
      </section>

      {/* BCV Engine + Inflation Monitor */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">BCV Engine · Tasa Oficial USD/VES</h2>
            <button
              type="button"
              disabled={busy}
              onClick={handleSyncBcvAuto}
              className="inline-flex items-center gap-1.5 rounded-xl border border-orange-500/40 bg-orange-500/15 px-3 py-1.5 text-xs font-bold text-orange-300 hover:bg-orange-500/25"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Consultar bcv.org.ve</span>
            </button>
          </div>

          <form onSubmit={handleSaveManualBcv} className="grid gap-2.5 sm:grid-cols-3">
            <input
              type="number"
              step="0.0001"
              required
              value={manualBcv}
              onChange={(e) => setManualBcv(e.target.value)}
              placeholder="Tasa oficial BCV"
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <input
              type="date"
              required
              value={manualBcvDate}
              onChange={(e) => setManualBcvDate(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              Registrar oficial
            </button>
          </form>

          <div className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
            {bcvRates.slice(0, 8).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                <span className="font-bold text-white tabular-nums">
                  {r.rate > 0 ? `Bs. ${r.rate.toFixed(4)}` : 'INDISPONIBLE'}
                </span>
                <div className="flex items-center gap-2">
                  <span className={r.verificationStatus === 'PENDIENTE_APROBACION' ? 'font-bold text-amber-300' : 'text-slate-400'}>
                    {formatShortDate(r.effectiveDate)} · {r.verificationStatus}
                  </span>
                  {r.verificationStatus === 'PENDIENTE_APROBACION' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setErr(null);
                        setMsg(null);
                        try {
                          await albaCreditApi.approveBcvRate(r.id);
                          setMsg(`Tasa de terceros Bs. ${r.rate.toFixed(4)} aprobada como oficial.`);
                        } catch (err) {
                          setErr(err instanceof Error ? err.message : 'Error aprobando tasa');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
                    >
                      Aprobar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Inflation Monitor (MONITOR ONLY) */}
        <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Activity className="h-4 w-4 text-orange-400" />
              Inflation Monitor (Solo lectura)
            </h2>
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[10px] font-bold text-slate-300">
              {inflationResult?.qualityStatus || 'PENDIENTE'}
            </span>
          </div>

          {inflationResult ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs space-y-1.5">
              <p>Variación BCV: <strong className="text-white">{inflationResult.variacionBCVPercent}%</strong></p>
              <p>
                Inflación IPC:{' '}
                <strong className="text-white">
                  {inflationResult.inflacionIPCPercent !== null ? `${inflationResult.inflacionIPCPercent}%` : 'Dato pendiente / no disponible'}
                </strong>
              </p>
              <p>
                Brecha (BCV - IPC):{' '}
                <strong className="text-orange-300">
                  {inflationResult.brechaPercent !== null ? `${inflationResult.brechaPercent}%` : 'Pendiente'}
                </strong>
              </p>
              <p className="text-slate-400">{inflationResult.interpretation}</p>
              {inflationResult.riskAlert && <p className="text-amber-300 font-semibold">{inflationResult.riskAlert}</p>}
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              Registra al menos 2 tasas oficiales BCV para activar la comparación contra IPC (nunca modifica deudas existentes).
            </p>
          )}

          <form onSubmit={handleSaveIpc} className="grid gap-2 sm:grid-cols-3">
            <input
              type="month"
              value={ipcPeriod}
              onChange={(e) => setIpcPeriod(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <input
              type="number"
              step="0.01"
              required
              value={ipcIndex}
              onChange={(e) => setIpcIndex(e.target.value)}
              placeholder="Índice IPC oficial"
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <button type="submit" className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold text-white">
              Cargar IPC
            </button>
          </form>
        </section>
      </div>

      {/* Bank Accounts & Versioned Rules */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={handleSaveBankAccount} className="space-y-3 rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Building2 className="h-4 w-4 text-orange-400" />
            Datos bancarios receptores ({bankAccounts.length})
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <input required value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Banco receptor *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
            <input required value={accountHolder} onChange={(e) => setAccountHolder(e.target.value)} placeholder="Titular *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
            <input required value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="RIF / Cédula *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
            <input required value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="Cuenta o Teléfono Pago Móvil *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <select value={accountType} onChange={(e) => setAccountType(e.target.value as 'pago_movil' | 'corriente' | 'ahorro')} className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white">
              <option value="pago_movil">Pago Móvil (VES)</option>
              <option value="corriente">Cuenta Corriente (VES)</option>
              <option value="ahorro">Cuenta Ahorro (VES)</option>
            </select>
            <input value={bankInstructions} onChange={(e) => setBankInstructions(e.target.value)} placeholder="Instrucciones (opcional)" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
          </div>
          <button type="submit" disabled={busy} className="rounded-xl bg-orange-500 px-4 py-2 text-xs font-bold text-slate-950">
            Agregar cuenta receptora
          </button>
        </form>

        <form onSubmit={handleSaveRules} className="space-y-3 rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Settings2 className="h-4 w-4 text-orange-400" />
            Reglas versionadas y Feature Flag ({rules.versionId})
          </h2>
          <div className="space-y-2 text-xs text-slate-300">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={rules.albaCreditEnabled}
                onChange={(e) => setRules({ ...rules, albaCreditEnabled: e.target.checked })}
                className="accent-orange-500"
              />
              <span>Habilitar Alba Credit (Feature Flag)</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={rules.financingFeesLegalApproved}
                onChange={(e) => setRules({ ...rules, financingFeesLegalApproved: e.target.checked })}
                className="accent-orange-500"
              />
              <span>Validación jurídica documentada para cargos en producción</span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {(['bronce', 'plata', 'oro', 'platino'] as const).map((tier) => (
              <div key={tier} className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                <p className="font-bold uppercase text-orange-300">{tier}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Cupo (USD)</span>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      value={Math.round(rules.tiers[tier].creditLimitCents / 100)}
                      onChange={(e) => {
                        const usd = Math.max(0, Number(e.target.value) || 0);
                        setRules({
                          ...rules,
                          tiers: {
                            ...rules.tiers,
                            [tier]: { ...rules.tiers[tier], creditLimitCents: Math.round(usd * 100) },
                          },
                        });
                      }}
                      className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white tabular-nums"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Cargo sim (%)</span>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={Number((rules.tiers[tier].financingFeeBps / 100).toFixed(2))}
                      onChange={(e) => {
                        const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                        setRules({
                          ...rules,
                          tiers: {
                            ...rules.tiers,
                            [tier]: { ...rules.tiers[tier], financingFeeBps: Math.round(pct * 100) },
                          },
                        });
                      }}
                      className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white tabular-nums"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
          {/* Dynamic 15-day surcharge & BCV monthly inflation controls */}
          <div className="space-y-3 rounded-2xl border border-orange-500/25 bg-slate-950/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-extrabold text-white">
                Ajuste mensual de recargos por inflación BCV (1/2/3 cuotas cada 15 días)
              </p>
              {(rules.bcvMonthlyInflationRate ?? INFLACION_MENSUAL_BCV) > 0.1 && (
                <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-[10px] font-extrabold text-rose-300">
                  Inflación &gt;10%: +5% automático aplicado
                </span>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] text-slate-400">Inflación mensual BCV (%)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  value={Number(((rules.bcvMonthlyInflationRate ?? INFLACION_MENSUAL_BCV) * 100).toFixed(2))}
                  onChange={(e) => {
                    const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                    setRules({ ...rules, bcvMonthlyInflationRate: Math.round(pct * 100) / 10000 });
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white tabular-nums"
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-slate-400">Mora cada 15 días sobre cuota vencida (%)</span>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max="10"
                  value={Number(((rules.lateFeeRatePer15DaysBps ?? 75) / 100).toFixed(2))}
                  onChange={(e) => {
                    const pct = Math.max(0, Math.min(10, Number(e.target.value) || 0));
                    setRules({ ...rules, lateFeeRatePer15DaysBps: Math.round(pct * 100) });
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white tabular-nums"
                />
              </label>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-[11px] tabular-nums">
              {[1, 2, 3].map((n) => {
                const s = computeInstallmentSurchargeBps(n, rules);
                return (
                  <div key={n} className="rounded-xl border border-slate-800 bg-slate-900/80 p-2">
                    <span className="block text-slate-400">
                      {n} cuota{n > 1 ? 's' : ''} ({n * 15}d)
                    </span>
                    <strong className="text-sm font-extrabold text-orange-300">
                      {(s.feeBps / 100).toFixed(1)}%
                    </strong>
                  </div>
                );
              })}
            </div>
          </div>

          <button type="submit" disabled={busy} className="rounded-xl border border-orange-500/40 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-300">
            Guardar nueva versión de reglas
          </button>
        </form>
      </div>

      {/* Originate New Alba Credit Contract (Authoritative Backend) */}
      <form
        onSubmit={handleOriginateContract}
        className="space-y-4 rounded-3xl border border-orange-500/30 bg-slate-900/70 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-white">Originar nuevo contrato Alba Credit (1 a 3 cuotas)</h2>
            <p className="text-[11px] text-slate-400">
              Cálculo autoritativo en centavos en el backend, con tope de 3 cuotas por mes calendario y fotografía contractual inmutable.
            </p>
          </div>
          {(() => {
            try {
              const prev = previewCreditPlan({
                cashPriceCents: SERVICE_CASH_PRICES_CENTS[origModality],
                tierId: 'bronce',
                installmentCount: origCount,
                ruleVersion: rules,
                dueDates: origDueDates.slice(0, origCount),
              });
              return (
                <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-1.5 text-right text-[11px] tabular-nums">
                  <span className="text-slate-400">Contado {formatUsdCents(prev.cashPriceCents)} · Total </span>
                  <strong className="text-orange-300">{formatUsdCents(prev.totalFinancedCents)}</strong>
                </div>
              );
            } catch {
              return null;
            }
          })()}
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <select
            required
            value={origCustomerId}
            onChange={(e) => setOrigCustomerId(e.target.value)}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value="">Seleccionar cliente...</option>
            {clients.map((c) => (
              <option key={c.uid} value={c.uid}>
                {c.fullName} ({c.idNumber})
              </option>
            ))}
          </select>

          <select
            value={origModality}
            onChange={(e) => {
              const mod = e.target.value as ServiceModality;
              setOrigModality(mod);
              setOrigPeriodKey(computePeriodKey(mod));
            }}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value="sesion">Sesión ($1.50)</option>
            <option value="semana">Semana ($5.00)</option>
            <option value="mensualidad">Mensualidad ($18.00)</option>
          </select>

          <input
            type="text"
            required
            value={origPeriodKey}
            onChange={(e) => setOrigPeriodKey(e.target.value)}
            placeholder="Clave período (ej. MES-2027-01)"
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          />

          <select
            value={origCount}
            onChange={(e) => setOrigCount(Number(e.target.value))}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value={1}>1 cuota</option>
            <option value={2}>2 cuotas</option>
            <option value={3}>3 cuotas (máximo)</option>
          </select>
        </div>

        {(() => {
          const s = computeInstallmentSurchargeBps(origCount, rules);
          const cal = calcularCalendarioPagos({
            fechaSolicitud: parseIsoToUtcNoon(todayIsoDate()),
            cuotas: (origCount <= 1 ? 1 : origCount === 2 ? 2 : 3) as 1 | 2 | 3,
            montoPrincipal: SERVICE_CASH_PRICES_CENTS[origModality] / 100,
            recargoPorcentaje: s.feeBps / 10000,
          });
          return (
            <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
              <p className="text-[11px] font-bold text-slate-300">
                Fechas calculadas automáticamente por el Motor Inteligente (perfil: {cal.perfilSolicitud}, no editables):
              </p>
              <div className="grid gap-2 sm:grid-cols-3">
                {cal.fechasPagoIso.map((iso, idx) => (
                  <div key={`${iso}_${idx}`} className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs">
                    <span className="block text-[10px] text-slate-400">
                      Cuota {idx + 1}
                      {cal.ajustesDiaHabil[idx] && (
                        <span className="ml-1 rounded bg-sky-500/20 px-1 py-0.5 text-[9px] font-bold text-sky-300">
                          Viernes hábil
                        </span>
                      )}
                    </span>
                    <strong className="text-white tabular-nums">{formatShortDate(iso)}</strong>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        <button
          type="submit"
          disabled={busy || !origCustomerId}
          className="rounded-xl bg-orange-500 px-5 py-2.5 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-50"
        >
          {busy ? 'Originando...' : 'Originar contrato Alba Credit'}
        </button>
      </form>

      {/* Receipt Inspection Modal */}
      {inspectReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg space-y-4 rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-white">Verificar abono bancario</h3>
              <button type="button" onClick={() => setInspectReceipt(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-1 text-xs text-slate-300">
              <p><strong>Cliente:</strong> {inspectReceipt.customerName}</p>
              <p><strong>Banco origen:</strong> {inspectReceipt.originBank} · <strong>Ref:</strong> {inspectReceipt.referenceNumber}</p>
              <p><strong>Reportado:</strong> {formatVesCents(inspectReceipt.reportedAmountVesCents)} (Esperado: {formatVesCents(inspectReceipt.expectedAmountVesCents)})</p>
              <p><strong>Tasa BCV congelada:</strong> Bs. {inspectReceipt.appliedBcvRate.toFixed(4)} ({formatShortDate(inspectReceipt.appliedBcvEffectiveDate)})</p>
            </div>
            {inspectReceipt.receiptImageDataUrl && (
              <img
                src={inspectReceipt.receiptImageDataUrl}
                alt="Comprobante bancario"
                className="max-h-64 w-full rounded-2xl border border-slate-700 object-contain bg-slate-950"
              />
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={partialConfirmUsd}
                onChange={(e) => setPartialConfirmUsd(e.target.value)}
                placeholder={`USD a confirmar (total: ${(inspectReceipt.expectedAmountUsdCents / 100).toFixed(2)})`}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                type="text"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Motivo obligatorio si rechazas..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy || rejectReason.trim().length < 5}
                onClick={() => handleRejectReport(inspectReceipt)}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-300 disabled:opacity-40"
              >
                Rechazar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleConfirmReport(inspectReceipt)}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                {partialConfirmUsd ? 'Confirmar abono parcial' : 'Confirmar abono real'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Owner-only Payment Reversal Modal (Compensating Ledger Entry) */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-4 rounded-3xl border border-rose-500/40 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-white">Reversar pago confirmado</h3>
              <button type="button" onClick={() => setReverseTarget(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300">
              Esta operación <strong>no elimina</strong> ningún registro. Creará un asiento compensatorio en el ledger doble, restaurará el saldo de la cuota y del cupo, y dejará rastro en auditoría.
            </p>
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">
              <p><strong>Cliente:</strong> {reverseTarget.customerName}</p>
              <p><strong>Ref:</strong> {reverseTarget.referenceNumber} ({reverseTarget.originBank})</p>
              <p><strong>Monto confirmado:</strong> {formatUsdCents(reverseTarget.confirmedUsdCents ?? reverseTarget.expectedAmountUsdCents)}</p>
            </div>
            <input
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Motivo obligatorio del reverso (mín. 5 caracteres)..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy || reverseReason.trim().length < 5}
                onClick={() => handleReverseReport(reverseTarget)}
                className="rounded-xl bg-rose-500 px-4 py-2 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-40"
              >
                {busy ? 'Reversando...' : 'Confirmar reverso'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
