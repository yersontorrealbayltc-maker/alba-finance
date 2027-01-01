import React, { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { CheckCircle2, FileCheck2, Search, ShieldAlert, UserCheck, X } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import type { UserProfile } from '../../types';
import {
  SERVICE_CASH_PRICES_CENTS,
  type CreditContract,
  type CreditInstallment,
  type CreditProfile,
  type PaymentReport,
  type ServiceModality,
} from '../../../shared/albaCredit/types';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';

interface CreditRequestItem {
  id: string;
  customerId: string;
  customerName: string;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  installmentCount: number;
  dueDates: string[];
  estimatedTotalUsdCents: number;
  status: 'pendiente' | 'aprobada' | 'rechazada';
  createdAt: string;
}

interface Props {
  clients: UserProfile[];
  contracts: CreditContract[];
  reports: PaymentReport[];
}

export const Client360AndRequestsSection: React.FC<Props> = ({ clients, contracts, reports }) => {
  const { firebaseUser } = useAuth();
  const [requests, setRequests] = useState<CreditRequestItem[]>([]);
  const [profiles, setProfiles] = useState<Record<string, CreditProfile>>({});
  const [installments, setInstallments] = useState<CreditInstallment[]>([]);
  const [search, setSearch] = useState('');
  const [selectedClientUid, setSelectedClientUid] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    unsubs.push(
      onSnapshot(collection(db, 'credit_requests'), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CreditRequestItem, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setRequests(list);
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'credit_profiles'), (snap) => {
        const map: Record<string, CreditProfile> = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data() as CreditProfile;
        });
        setProfiles(map);
      })
    );
    unsubs.push(
      onSnapshot(collection(db, 'credit_installments'), (snap) => {
        setInstallments(snap.docs.map((d) => d.data() as CreditInstallment));
      })
    );
    return () => unsubs.forEach((u) => u());
  }, []);

  const pendingRequests = requests.filter((r) => r.status === 'pendiente');

  const handleApproveRequest = async (req: CreditRequestItem) => {
    if (!firebaseUser) return;
    setBusyId(req.id);
    setMsg(null);
    setErr(null);
    try {
      await albaCreditApi.originateContract({
        customerId: req.customerId,
        serviceModality: req.serviceModality,
        servicePeriodKey: req.servicePeriodKey,
        cashPriceCents: SERVICE_CASH_PRICES_CENTS[req.serviceModality],
        installmentCount: req.installmentCount,
        dueDates: req.dueDates,
        acceptedByCustomerAt: req.createdAt,
        idempotencyKey: `REQ_${req.id}`,
      });
      await updateDoc(doc(db, 'credit_requests', req.id), {
        status: 'aprobada',
        reviewedBy: firebaseUser.uid,
        reviewedAt: new Date().toISOString(),
      });
      setMsg(`Solicitud de ${req.customerName} aprobada y contrato formalizado atómicamente.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo aprobar la solicitud.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectRequest = async (req: CreditRequestItem) => {
    if (!firebaseUser) return;
    const reason = (rejectReasons[req.id] || '').trim();
    if (reason.length < 5) {
      setErr('Indica un motivo de rechazo de al menos 5 caracteres.');
      return;
    }
    setBusyId(req.id);
    setErr(null);
    try {
      await updateDoc(doc(db, 'credit_requests', req.id), {
        status: 'rechazada',
        rejectionReason: reason,
        reviewedBy: firebaseUser.uid,
        reviewedAt: new Date().toISOString(),
      });
      setRejectReasons((prev) => ({ ...prev, [req.id]: '' }));
      setMsg(`Solicitud de ${req.customerName} rechazada con motivo registrado.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo rechazar.');
    } finally {
      setBusyId(null);
    }
  };

  const filteredClients = clients.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      c.fullName.toLowerCase().includes(q) ||
      c.idNumber.toLowerCase().includes(q) ||
      c.phone.includes(q)
    );
  });

  const selectedClient = selectedClientUid ? clients.find((c) => c.uid === selectedClientUid) : null;
  const selectedProfile = selectedClientUid ? profiles[selectedClientUid] : null;
  const selectedContracts = selectedClientUid ? contracts.filter((c) => c.customerId === selectedClientUid) : [];
  const selectedInstallments = selectedClientUid ? installments.filter((i) => i.customerId === selectedClientUid) : [];
  const selectedReports = selectedClientUid ? reports.filter((r) => r.customerId === selectedClientUid) : [];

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
          <ShieldAlert className="h-4 w-4 text-rose-400" />
          <span>{err}</span>
        </div>
      )}

      {/* Pending Credit Requests Queue */}
      {pendingRequests.length > 0 && (
        <section className="rounded-3xl border border-orange-500/35 bg-orange-500/10 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-orange-200">
            <FileCheck2 className="h-4 w-4" />
            Solicitudes de crédito pendientes de aprobación ({pendingRequests.length})
          </h2>
          <div className="mt-3 space-y-2.5">
            {pendingRequests.map((req) => (
              <div
                key={req.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 text-xs"
              >
                <div className="min-w-[220px] flex-1">
                  <p className="font-bold text-white">
                    {req.customerName} · {req.serviceModality.toUpperCase()} ({req.installmentCount} cuotas)
                  </p>
                  <p className="mt-0.5 text-slate-400">
                    Período {req.servicePeriodKey} · Estimado {formatUsdCents(req.estimatedTotalUsdCents)} · Fechas:{' '}
                    {req.dueDates.map((d) => formatShortDate(d)).join(', ')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={rejectReasons[req.id] || ''}
                    onChange={(e) => setRejectReasons((prev) => ({ ...prev, [req.id]: e.target.value }))}
                    placeholder="Motivo si rechazas..."
                    className="w-44 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busyId === req.id}
                    onClick={() => handleRejectRequest(req)}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-bold text-rose-300"
                  >
                    Rechazar
                  </button>
                  <button
                    type="button"
                    disabled={busyId === req.id}
                    onClick={() => handleApproveRequest(req)}
                    className="rounded-xl bg-emerald-500 px-3.5 py-1.5 font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    {busyId === req.id ? 'Procesando...' : 'Aprobar y formalizar'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Treinta-style 360° Client Directory */}
      <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <UserCheck className="h-4 w-4 text-orange-400" />
            Directorio y Ficha 360° de Clientes ({clients.length})
          </h2>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar nombre, cédula o teléfono..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-8 pr-3 text-xs text-white"
            />
          </div>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredClients.slice(0, 12).map((c) => {
            const p = profiles[c.uid];
            return (
              <button
                key={c.uid}
                type="button"
                onClick={() => setSelectedClientUid(c.uid)}
                className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5 text-left text-xs transition hover:border-orange-500/50"
              >
                <div>
                  <p className="font-bold text-white">{c.fullName}</p>
                  <p className="text-[11px] text-slate-400">
                    {c.idNumber} · KYC: <span className="uppercase">{c.verificationStatus}</span>
                  </p>
                </div>
                <div className="text-right tabular-nums">
                  <p className="font-bold text-orange-300 uppercase">{p?.tierId || 'bronce'}</p>
                  <p className="text-[11px] text-slate-400">
                    Uso: {formatUsdCents(p?.usedCreditCents || 0)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 360° Client Financial Modal */}
      {selectedClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-h-[85vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold text-white">Ficha 360° · {selectedClient.fullName}</h3>
                <p className="text-xs text-slate-400">
                  {selectedClient.email} · {selectedClient.phone} · ID {selectedClient.idNumber} · KYC {selectedClient.verificationStatus}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedClientUid(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                <p className="text-slate-400">Nivel</p>
                <p className="mt-0.5 font-extrabold uppercase text-orange-300">{selectedProfile?.tierId || 'bronce'}</p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                <p className="text-slate-400">Puntos</p>
                <p className="mt-0.5 font-extrabold text-white">{selectedProfile?.points ?? 0} pts</p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                <p className="text-slate-400">🎁 Bono disponible</p>
                <p className="mt-0.5 font-extrabold text-emerald-400">
                  {formatUsdCents(
                    Math.max(
                      0,
                      (selectedProfile?.bonusBalanceCents ?? selectedProfile?.creditLimitCents ?? 600) -
                        (selectedProfile?.bonusReservedCents ?? 0)
                    )
                  )}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                <p className="text-slate-400">Deuda actual</p>
                <p className="mt-0.5 font-extrabold text-amber-300">{formatUsdCents(selectedProfile?.usedCreditCents || 0)}</p>
              </div>
            </div>

            {selectedProfile && (
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-3.5 text-xs space-y-1.5">
                <p className="font-bold text-emerald-300">Próximo bono y requisitos</p>
                {selectedProfile.tierId === 'platino' ? (
                  <p className="text-slate-300">
                    {selectedProfile.bonusDepletedAt
                      ? `Reintegro Platino ($9.00): 6 meses desde ${formatShortDate(selectedProfile.bonusDepletedAt)} · Pagado a tiempo desde $0: ${formatUsdCents(selectedProfile.paidSinceDepletedCents || 0)} / $108.00 (6 mensualidades) sin cuotas vencidas.`
                      : 'Nivel Platino con bono activo. El conteo de 6 meses + $108 inicia al agotar el saldo a $0.'}
                  </p>
                ) : (
                  <p className="text-slate-300">
                    Siguiente nivel:{' '}
                    <strong className="text-white">
                      {selectedProfile.tierId === 'bronce'
                        ? `Plata ($9.00) al llegar a 30 pts (faltan ${Math.max(0, 30 - (selectedProfile.points || 0))} pts)`
                        : selectedProfile.tierId === 'plata'
                          ? `Oro ($18.00) al llegar a 100 pts (faltan ${Math.max(0, 100 - (selectedProfile.points || 0))} pts)`
                          : `Platino ($27.00) al llegar a 220 pts (faltan ${Math.max(0, 220 - (selectedProfile.points || 0))} pts)`}
                    </strong>
                    .
                  </p>
                )}
                {Array.isArray(selectedProfile.pointsHistory) && selectedProfile.pointsHistory.length > 0 && (
                  <div className="pt-1.5 space-y-1 border-t border-slate-800">
                    <p className="text-[11px] font-semibold text-slate-400">Historial reciente de puntos</p>
                    {selectedProfile.pointsHistory.slice(-4).reverse().map((h, i) => (
                      <div key={`${h.createdAt}_${i}`} className="flex justify-between text-[11px] tabular-nums">
                        <span className="text-slate-300">{h.reason}</span>
                        <span className={h.delta >= 0 ? 'font-bold text-emerald-400' : 'font-bold text-rose-400'}>
                          {h.delta >= 0 ? `+${h.delta}` : h.delta} pts
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 text-xs">
              <p className="font-bold text-white">Contratos ({selectedContracts.length}) y Cuotas ({selectedInstallments.length})</p>
              {selectedContracts.length === 0 ? (
                <p className="text-slate-400">Sin contratos Alba Credit todavía.</p>
              ) : (
                selectedContracts.map((c) => (
                  <div key={c.id} className="flex justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                    <span>{c.serviceModality.toUpperCase()} ({c.servicePeriodKey}) · {c.status}</span>
                    <span className="font-bold text-orange-300 tabular-nums">Pendiente: {formatUsdCents(c.remainingUsdCents)}</span>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 text-xs">
              <p className="font-bold text-white">Pagos reportados ({selectedReports.length})</p>
              {selectedReports.length === 0 ? (
                <p className="text-slate-400">Sin pagos bancarios reportados.</p>
              ) : (
                selectedReports.slice(0, 10).map((r) => {
                  const isContado = r.paymentKind === 'contado';
                  const modLabel =
                    r.serviceModality === 'mensualidad'
                      ? 'Mensualidad'
                      : r.serviceModality === 'semana'
                        ? 'Semana'
                        : 'Sesión';
                  return (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                      <div>
                        <span className="font-semibold text-white">
                          {isContado
                            ? `Contado · ${modLabel}${r.servicePeriodKey ? ` (${r.servicePeriodKey})` : ''}`
                            : `Cuota · Ref. ${r.referenceNumber}`}
                        </span>
                        <span className="ml-1.5 text-[11px] text-slate-400">
                          {isContado ? `Ref. ${r.referenceNumber} · ` : ''}({r.originBank}) · {r.status}
                        </span>
                      </div>
                      <span className="font-bold text-white tabular-nums">
                        {formatVesCents(r.reportedAmountVesCents)} ({formatUsdCents(r.expectedAmountUsdCents)})
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
