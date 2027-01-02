import React, { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { reviewClientVerification, reviewExtensionRequest } from '../../services/firestoreService';
import { DEFAULT_CREDIT_CONFIG, type ExtensionRequest, type FiadoAccount, type UserProfile } from '../../types';
import { SERVICE_CASH_PRICES_CENTS, type ServiceModality } from '../../../shared/albaCredit/types';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { formatShortDate } from '../../utils/financeEngine';
import { Badge, Button, Card, EmptyState } from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';

interface CreditRequestDoc {
  id: string;
  customerId: string;
  customerName: string;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  installmentCount: number;
  dueDates: string[];
  estimatedTotalUsdCents: number;
  bonusReservedCents?: number;
  status: 'pendiente' | 'aprobada' | 'rechazada';
  createdAt: string;
}

type ApprovalChip = 'todo' | 'credito' | 'kyc' | 'prorroga';

interface Props {
  users: UserProfile[];
  accounts: FiadoAccount[];
  extensions: ExtensionRequest[];
  globalExposureExceeded?: boolean;
}

export const OwnerApprovalsModule: React.FC<Props> = ({ users, accounts, extensions, globalExposureExceeded = false }) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();
  const [chip, setChip] = useState<ApprovalChip>('todo');
  const [creditRequests, setCreditRequests] = useState<CreditRequestDoc[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'credit_requests'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<CreditRequestDoc, 'id'>) }))
          .filter((r) => r.status === 'pendiente');
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setCreditRequests(list);
      },
      () => {}
    );
  }, []);

  const pendingKyc = users.filter((u) => u.role === 'client' && u.verificationStatus === 'pendiente');
  const pendingExt = extensions.filter((e) => e.status === 'pendiente');

  const accountByUid = Object.fromEntries(accounts.map((a) => [a.customerId, a]));

  const totalCount = creditRequests.length + pendingKyc.length + pendingExt.length;

  const approveCredit = async (req: CreditRequestDoc & { downPaymentCents?: number; downPaymentPercent?: number; totalFinancedCents?: number }) => {
    if (!firebaseUser) return;
    setBusyId(req.id);
    try {
      const res = await albaCreditApi.approveCreditRequest(req.id);
      toast.success(
        'Aprobado · Esperando inicial',
        `${req.customerName} tiene 24h para pagar su inicial de ${formatUsdCents(res.downPaymentCents)} (${res.downPaymentPercent}%).`
      );
    } catch (err) {
      toast.error('Error aprobando crédito', err instanceof Error ? err.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const rejectCredit = async (req: CreditRequestDoc) => {
    if (!firebaseUser) return;
    const reason = (reasons[req.id] || '').trim();
    if (reason.length < 5) {
      toast.warning('Indica un motivo de rechazo (mínimo 5 caracteres)');
      return;
    }
    setBusyId(req.id);
    try {
      await albaCreditApi.rejectCreditRequest(req.id, reason);
      toast.info('Solicitud rechazada y bono reservado devuelto al cliente');
    } catch (err) {
      toast.error('No se pudo rechazar', err instanceof Error ? err.message : '');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {globalExposureExceeded && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <strong>Alerta de tope global:</strong> la deuda total activa supera el tope sugerido del gimnasio. Puedes aprobar bajo tu criterio o pedir abono previo.
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: 'todo', label: `Todas (${totalCount})` },
            { id: 'credito', label: `Crédito (${creditRequests.length})` },
            { id: 'kyc', label: `KYC (${pendingKyc.length})` },
            { id: 'prorroga', label: `Prórroga (${pendingExt.length})` },
          ] as const
        ).map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setChip(c.id)}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold ${
              chip === c.id ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {totalCount === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="h-8 w-8 text-emerald-400" />}
          title="Bandeja de aprobaciones al día"
          description="No tienes solicitudes de crédito, verificaciones KYC ni prórrogas pendientes."
        />
      ) : (
        <div className="space-y-3">
          {(chip === 'todo' || chip === 'credito') &&
            creditRequests.map((req) => {
              const curDebt = accountByUid[req.customerId]?.currentDebt || 0;
              const extReq = req as CreditRequestDoc & {
                downPaymentCents?: number;
                downPaymentPercent?: number;
                totalFinancedCents?: number;
              };
              const dpPct = extReq.downPaymentPercent ?? 60;
              const dpCents =
                typeof extReq.downPaymentCents === 'number'
                  ? extReq.downPaymentCents
                  : Math.round(((SERVICE_CASH_PRICES_CENTS[req.serviceModality] - (req.bonusReservedCents || 0)) * dpPct) / 100);
              return (
                <Card key={req.id} className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="warning">Solicitud de crédito</Badge>
                        <Badge tone="info">Inicial ({dpPct}%): {formatUsdCents(dpCents)}</Badge>
                        {req.bonusReservedCents ? (
                          <Badge tone="success">🎁 Bono reservado: {formatUsdCents(req.bonusReservedCents)}</Badge>
                        ) : null}
                      </div>
                      <h3 className="mt-1.5 text-sm font-extrabold text-white">
                        {req.customerName} · {req.serviceModality.toUpperCase()} ({req.installmentCount} cuotas)
                      </h3>
                      <p className="text-xs text-[#94a3b8]">
                        Inicial a cobrar hoy: <strong className="text-[#f97316]">{formatUsdCents(dpCents)}</strong> ·
                        Deuda actual: <strong className="text-white">${curDebt.toFixed(2)}</strong> · Total plan:{' '}
                        <strong className="text-orange-300">{formatUsdCents(req.estimatedTotalUsdCents)}</strong> · Fechas:{' '}
                        {req.dueDates.map(formatShortDate).join(', ')}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={reasons[req.id] || ''}
                      onChange={(e) => setReasons((p) => ({ ...p, [req.id]: e.target.value }))}
                      placeholder="Motivo si rechazas..."
                      className="min-h-[40px] flex-1 rounded-xl border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
                    />
                    <Button size="sm" variant="danger" loading={busyId === req.id} onClick={() => rejectCredit(req)}>
                      <XCircle className="h-4 w-4" />
                      <span>Rechazar</span>
                    </Button>
                    <Button size="sm" variant="primary" loading={busyId === req.id} onClick={() => approveCredit(req)}>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Aprobar</span>
                    </Button>
                  </div>
                </Card>
              );
            })}

          {(chip === 'todo' || chip === 'kyc') &&
            pendingKyc.map((u) => (
              <Card key={u.uid} className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="text-xs">
                    <Badge tone="info">Verificación KYC</Badge>
                    <p className="mt-1 text-sm font-extrabold text-white">{u.fullName}</p>
                    <p className="text-[#94a3b8]">{u.idNumber} · {u.phone} · Antes: pendiente → Después: aprobado</p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    loading={busyId === u.uid}
                    onClick={async () => {
                      if (!firebaseUser) return;
                      setBusyId(u.uid);
                      await reviewClientVerification({
                        customerId: u.uid,
                        status: 'rechazado',
                        reviewerUid: firebaseUser.uid,
                        reviewerEmail: firebaseUser.email || '',
                        config: DEFAULT_CREDIT_CONFIG,
                      });
                      setBusyId(null);
                      toast.info('KYC rechazado');
                    }}
                  >
                    Rechazar
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busyId === u.uid}
                    onClick={async () => {
                      if (!firebaseUser) return;
                      setBusyId(u.uid);
                      await reviewClientVerification({
                        customerId: u.uid,
                        status: 'aprobado',
                        reviewerUid: firebaseUser.uid,
                        reviewerEmail: firebaseUser.email || '',
                        config: DEFAULT_CREDIT_CONFIG,
                      });
                      setBusyId(null);
                      toast.success('Identidad aprobada');
                    }}
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span>Aprobar KYC</span>
                  </Button>
                </div>
              </Card>
            ))}

          {(chip === 'todo' || chip === 'prorroga') &&
            pendingExt.map((ex) => {
              const acc = accountByUid[ex.customerId];
              return (
                <Card key={ex.id} className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs">
                    <Badge tone="warning">Prórroga +{ex.requestedDays} días</Badge>
                    <p className="mt-1 text-sm font-extrabold text-white">{ex.customerName}</p>
                    <p className="text-[#94a3b8]">Motivo: {ex.reason}</p>
                    <p className="text-[11px] text-slate-400">
                      Vencimiento actual: {formatShortDate(ex.currentDueDate || acc?.paymentDueDate || null)} → +{ex.requestedDays} días
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="danger"
                      loading={busyId === ex.id}
                      onClick={async () => {
                        if (!firebaseUser) return;
                        setBusyId(ex.id);
                        await reviewExtensionRequest({
                          requestId: ex.id,
                          customerId: ex.customerId,
                          requestedDays: ex.requestedDays,
                          currentDueDate: ex.currentDueDate || acc?.paymentDueDate || null,
                          decision: 'rechazada',
                          actorUid: firebaseUser.uid,
                          actorEmail: firebaseUser.email || '',
                        });
                        setBusyId(null);
                        toast.info('Prórroga rechazada');
                      }}
                    >
                      Rechazar
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busyId === ex.id}
                      onClick={async () => {
                        if (!firebaseUser) return;
                        setBusyId(ex.id);
                        await reviewExtensionRequest({
                          requestId: ex.id,
                          customerId: ex.customerId,
                          requestedDays: ex.requestedDays,
                          currentDueDate: ex.currentDueDate || acc?.paymentDueDate || null,
                          decision: 'aprobada',
                          actorUid: firebaseUser.uid,
                          actorEmail: firebaseUser.email || '',
                        });
                        setBusyId(null);
                        toast.success('Prórroga aprobada');
                      }}
                    >
                      Aprobar
                    </Button>
                  </div>
                </Card>
              );
            })}
        </div>
      )}
    </div>
  );
};
