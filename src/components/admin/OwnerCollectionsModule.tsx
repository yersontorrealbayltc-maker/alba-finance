import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { Bell, CheckCircle2, DollarSign, FileDown, Handshake, MessageCircle, Play, ShieldOff } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { logCollectionReminder } from '../../services/firestoreService';
import type { FiadoAccount, GymCreditConfig, UserProfile } from '../../types';
import type { CreditInstallment } from '../../../shared/albaCredit/types';
import type { AgingBuckets } from '../../../shared/albaCredit/financeMetricsEngine';
import {
  DEFAULT_COMPLIANCE_CONFIG,
  type ComplianceConfig,
  type PaymentAgreementRecord,
} from '../../../shared/albaCredit/complianceEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { addDaysIso, buildWhatsAppReminderUrl, evaluateDelinquency, formatMoney, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { openPrintablePdf } from '../../utils/pdfExport';
import { Badge, Button, Card, EmptyState, Input, Tabs } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';

interface PaymentPromiseDoc {
  id: string;
  customerId: string;
  customerName: string;
  promisedDate: string;
  promisedAmountUsd: number;
  note?: string;
  status: 'pendiente' | 'cumplida' | 'incumplida';
  createdAt: string;
}

type ColTab = 'morosos' | 'agenda' | 'promesas' | 'mensajes';

interface Props {
  accounts: FiadoAccount[];
  config: GymCreditConfig;
  installments?: CreditInstallment[];
  users?: UserProfile[];
  aging?: AgingBuckets;
  totalReceivableCents?: number;
  onCobrar?: () => void;
}

export const OwnerCollectionsModule: React.FC<Props> = ({
  accounts,
  config,
  installments = [],
  users = [],
  aging,
  totalReceivableCents = 0,
  onCobrar,
}) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<ColTab>('morosos');
  const [horizon, setHorizon] = useState<'hoy' | '7' | '30'>('7');
  const [promises, setPromises] = useState<PaymentPromiseDoc[]>([]);
  const [agreements, setAgreements] = useState<PaymentAgreementRecord[]>([]);
  const [complianceCfg, setComplianceCfg] = useState<ComplianceConfig>(DEFAULT_COMPLIANCE_CONFIG);
  const [runningAuto, setRunningAuto] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [selectedClientUid, setSelectedClientUid] = useState<string | null>(null);

  // Waive ("Eximir") modal state
  const [waiveTarget, setWaiveTarget] = useState<{ uid: string; name: string } | null>(null);
  const [waiveReason, setWaiveReason] = useState('');
  const [waiveBusy, setWaiveBusy] = useState(false);

  // Agreement ("Acuerdo") modal state
  const [agreementTarget, setAgreementTarget] = useState<{ uid: string; name: string; debtCents: number } | null>(null);
  const [agreementDate, setAgreementDate] = useState(() => addDaysIso(todayIsoDate(), 7));
  const [agreementNote, setAgreementNote] = useState('');
  const [agreementBusy, setAgreementBusy] = useState(false);

  const [dossierLoadingUid, setDossierLoadingUid] = useState<string | null>(null);

  useEffect(() => {
    const u1 = onSnapshot(
      collection(db, 'payment_promises'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentPromiseDoc, 'id'>) }));
        list.sort((a, b) => a.promisedDate.localeCompare(b.promisedDate));
        setPromises(list);
      },
      () => {}
    );
    const u2 = onSnapshot(
      collection(db, 'payment_agreements'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentAgreementRecord, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setAgreements(list);
      },
      () => {}
    );
    albaCreditApi
      .getComplianceConfig()
      .then((res) => setComplianceCfg(res.config))
      .catch(() => {});
    return () => {
      u1();
      u2();
    };
  }, []);

  const today = todayIsoDate();
  const todayMs = new Date(`${today}T00:00:00Z`).getTime();

  const userById = useMemo(() => {
    const m: Record<string, UserProfile> = {};
    users.forEach((u) => {
      m[u.uid] = u;
    });
    return m;
  }, [users]);

  const openAccounts = accounts.filter((a) => a.currentDebt > 0);

  // Unified overdue client list (Alba Credit overdue installments + legacy overdue fiado) sorted by max overdue days desc
  const overdueClients = useMemo(() => {
    const byUid = new Map<
      string,
      {
        uid: string;
        name: string;
        phone: string;
        totalDebtCents: number;
        maxOverdueDays: number;
        oldestDueDate: string;
        legacyAccount?: FiadoAccount;
      }
    >();

    for (const inst of installments) {
      if (inst.status === 'pagada' || inst.remainingUsdCents <= 0 || inst.dueDate >= today) continue;
      const days = Math.max(1, Math.floor((todayMs - new Date(`${inst.dueDate}T00:00:00Z`).getTime()) / 86400000));
      const u = userById[inst.customerId];
      const existing = byUid.get(inst.customerId);
      if (existing) {
        existing.totalDebtCents += inst.remainingUsdCents;
        if (days > existing.maxOverdueDays) {
          existing.maxOverdueDays = days;
          existing.oldestDueDate = inst.dueDate;
        }
      } else {
        byUid.set(inst.customerId, {
          uid: inst.customerId,
          name: u?.fullName || 'Cliente Alba Credit',
          phone: u?.phone || '',
          totalDebtCents: inst.remainingUsdCents,
          maxOverdueDays: days,
          oldestDueDate: inst.dueDate,
        });
      }
    }

    for (const acc of openAccounts) {
      const del = evaluateDelinquency(acc, config);
      if (del.overdueDays <= 0) continue;
      const cents = Math.round(acc.currentDebt * 100);
      const existing = byUid.get(acc.customerId);
      if (existing) {
        existing.totalDebtCents += cents;
        existing.legacyAccount = acc;
        if (del.overdueDays > existing.maxOverdueDays) {
          existing.maxOverdueDays = del.overdueDays;
          existing.oldestDueDate = acc.paymentDueDate || existing.oldestDueDate;
        }
      } else {
        byUid.set(acc.customerId, {
          uid: acc.customerId,
          name: acc.customerName,
          phone: acc.customerPhone,
          totalDebtCents: cents,
          maxOverdueDays: del.overdueDays,
          oldestDueDate: acc.paymentDueDate || today,
          legacyAccount: acc,
        });
      }
    }

    return Array.from(byUid.values()).sort((a, b) => b.maxOverdueDays - a.maxOverdueDays || b.totalDebtCents - a.totalDebtCents);
  }, [installments, openAccounts, config, today, todayMs, userById]);

  const agendaAccounts = openAccounts.filter((a) => {
    if (!a.paymentDueDate) return false;
    const diff = Math.round((new Date(`${a.paymentDueDate}T00:00:00Z`).getTime() - todayMs) / 86400000);
    if (horizon === 'hoy') return diff === 0;
    if (horizon === '7') return diff >= 0 && diff <= 7;
    return diff >= 0 && diff <= 30;
  });

  const handleSendWhatsApp = async (acc: FiadoAccount) => {
    if (!firebaseUser) return;
    const del = evaluateDelinquency(acc, config);
    const { url, message } = buildWhatsAppReminderUrl(acc.customerPhone, acc.customerName, acc.currentDebt, 'Saldo Alba Fitness', acc.paymentDueDate);
    try {
      await logCollectionReminder({
        account: acc,
        channel: 'whatsapp',
        stage: del.stageLabel,
        message,
        sentBy: firebaseUser.uid,
      });
      window.open(url, '_blank', 'noopener,noreferrer');
      toast.success(`Recordatorio listo para ${acc.customerName}`);
    } catch {
      toast.error('Error registrando recordatorio');
    }
  };

  const handleOpenWhatsAppDirect = (item: { name: string; phone: string; totalDebtCents: number; oldestDueDate: string }) => {
    const { url } = buildWhatsAppReminderUrl(item.phone, item.name, item.totalDebtCents / 100, 'Saldo Alba Credit', item.oldestDueDate);
    window.open(url, '_blank', 'noopener,noreferrer');
    toast.success(`WhatsApp listo para ${item.name}`);
  };

  const handleRunServerReminders = async () => {
    setRunningAuto(true);
    try {
      const res = await albaCreditApi.evaluateCompliance();
      toast.success(
        'Escalera evaluada',
        `${res.remindersSent} avisos · ${res.fixedFeesApplied} cargos fijos · ${res.pointsPenalized} ajustes pts · ${res.formalNoticesSent} avisos formales.`
      );
    } catch (err) {
      toast.error('No se pudo evaluar la escalera', err instanceof Error ? err.message : '');
    } finally {
      setRunningAuto(false);
    }
  };

  const handleWaiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waiveTarget || waiveReason.trim().length < 4) {
      toast.warning('Indica un motivo claro (mínimo 4 caracteres).');
      return;
    }
    setWaiveBusy(true);
    try {
      const res = await albaCreditApi.waiveCompliance({
        customerId: waiveTarget.uid,
        reason: waiveReason.trim(),
        restoreCredit: true,
      });
      toast.success(
        `Exención aplicada a ${waiveTarget.name}`,
        `Acceso reactivado · Cargos eximidos: ${formatUsdCents(res.waivedFeeCentsTotal)}`
      );
      setWaiveTarget(null);
      setWaiveReason('');
    } catch (err) {
      toast.error('Error al eximir', err instanceof Error ? err.message : '');
    } finally {
      setWaiveBusy(false);
    }
  };

  const handleCreateAgreement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agreementTarget || !agreementDate) return;
    setAgreementBusy(true);
    try {
      await albaCreditApi.proposePaymentAgreement({
        customerId: agreementTarget.uid,
        promisedDate: agreementDate,
        proposedAmountUsdCents: agreementTarget.debtCents,
        note: agreementNote.trim(),
      });
      toast.success('Acuerdo de pago aprobado', `Recordatorios pausados para ${agreementTarget.name} hasta ${formatShortDate(agreementDate)}.`);
      setAgreementTarget(null);
      setAgreementNote('');
    } catch (err) {
      toast.error('Error creando acuerdo', err instanceof Error ? err.message : '');
    } finally {
      setAgreementBusy(false);
    }
  };

  const handleReviewAgreement = async (ag: PaymentAgreementRecord, decision: 'aprobado' | 'rechazado') => {
    try {
      await albaCreditApi.reviewPaymentAgreement(ag.id, decision);
      toast.success(
        decision === 'aprobado' ? 'Acuerdo aprobado' : 'Acuerdo rechazado',
        decision === 'aprobado'
          ? `Se pausaron recordatorios para ${ag.customerName} hasta ${formatShortDate(ag.promisedDate)}.`
          : `Se notificó a ${ag.customerName}.`
      );
    } catch (err) {
      toast.error('Error revisando acuerdo', err instanceof Error ? err.message : '');
    }
  };

  const handleDownloadDossier = async (uid: string, fallbackName: string) => {
    setDossierLoadingUid(uid);
    try {
      const d = await albaCreditApi.getComplianceDossier(uid);
      const custName = String(d.customer?.fullName || fallbackName);
      const custIdNum = String(d.customer?.idNumber || '—');
      const tier = String(d.profile?.tierId || 'bronce').toUpperCase();
      const access = d.profile?.gymAccessStatus === 'en_pausa' ? 'En pausa' : 'Al día';
      openPrintablePdf({
        title: `Expediente de Cumplimiento · ${custName}`,
        subtitle: `C.I. ${custIdNum} · Nivel ${tier} · Acceso: ${access} · Generado ${formatShortDate(today)}`,
        summaryRows: [
          { label: 'Contratos registrados', value: String(d.contracts.length) },
          { label: 'Cuotas en historial', value: String(d.installments.length) },
          { label: 'Reportes de pago', value: String(d.paymentReports.length) },
          { label: 'Acuerdos de pago', value: String(d.agreements.length) },
          { label: 'Acciones de escalera registradas', value: String(d.complianceEvents.length) },
          { label: 'Nota de control', value: d.note },
        ],
        tableHeaders: ['Fecha', 'Tipo', 'Detalle'],
        tableRows: [
          ...d.complianceEvents.map((ev) => [
            formatShortDate(String(ev.createdAt || today)),
            String(ev.type || 'EVENTO'),
            String(ev.description || ''),
          ]),
          ...d.installments.map((inst) => [
            formatShortDate(String(inst.dueDate || today)),
            `CUOTA (${String(inst.status || '')})`,
            `Saldo ${formatUsdCents(Number(inst.remainingUsdCents || 0))} · Cargo fijo ${formatUsdCents(Number(inst.lateFeeCents || 0))}`,
          ]),
        ],
      });
      toast.success('Expediente listo para descargar/imprimir');
    } catch (err) {
      toast.error('No se pudo generar el expediente', err instanceof Error ? err.message : '');
    } finally {
      setDossierLoadingUid(null);
    }
  };

  const handleSaveComplianceCfg = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      await albaCreditApi.updateComplianceConfig(complianceCfg as unknown as Record<string, unknown>);
      toast.success('Reglas de cumplimiento guardadas', 'Los nuevos valores se aplicarán automáticamente.');
    } catch (err) {
      toast.error('Error guardando reglas', err instanceof Error ? err.message : '');
    } finally {
      setSavingCfg(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Cartera Header: Total por cobrar + Antigüedad 1-7 / 8-30 / +30 días */}
      <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 tabular-nums">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[#94a3b8]">Cartera total por cobrar</p>
            <p className="mt-0.5 text-2xl font-extrabold text-white">{formatUsdCents(totalReceivableCents)}</p>
          </div>
          <Button size="sm" variant="primary" loading={runningAuto} onClick={handleRunServerReminders}>
            <Play className="h-3.5 w-3.5" />
            <span>Evaluar escalera</span>
          </Button>
        </div>

        {aging && (
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
              <p className="text-[11px] font-semibold text-amber-200">1–7 días</p>
              <p className="mt-0.5 text-sm font-extrabold text-white">{formatUsdCents(aging.days1to7Cents)}</p>
              <p className="text-[10px] text-amber-200/80">{aging.count1to7} venc.</p>
            </div>
            <div className="rounded-xl border border-orange-500/30 bg-orange-500/10 p-3">
              <p className="text-[11px] font-semibold text-orange-200">8–30 días</p>
              <p className="mt-0.5 text-sm font-extrabold text-white">{formatUsdCents(aging.days8to30Cents)}</p>
              <p className="text-[10px] text-orange-200/80">{aging.count8to30} venc.</p>
            </div>
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3">
              <p className="text-[11px] font-semibold text-rose-200">+30 días</p>
              <p className="mt-0.5 text-sm font-extrabold text-white">{formatUsdCents(aging.daysOver30Cents)}</p>
              <p className="text-[10px] text-rose-200/80">{aging.countOver30} venc.</p>
            </div>
          </div>
        )}
      </Card>

      <Tabs
        items={[
          { id: 'morosos', label: 'Morosos', badge: overdueClients.length },
          { id: 'agenda', label: 'Agenda', badge: agendaAccounts.length },
          {
            id: 'promesas',
            label: 'Acuerdos',
            badge:
              agreements.filter((a) => a.status === 'pendiente').length +
              promises.filter((p) => p.status === 'pendiente').length,
          },
          { id: 'mensajes', label: 'Reglas' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'morosos' && (
        overdueClients.length === 0 ? (
          <EmptyState icon={<CheckCircle2 className="h-8 w-8 text-emerald-400" />} title="Cero morosidad" description="Todos tus clientes están al día." />
        ) : (
          <div className="space-y-2.5">
            {overdueClients.map((item) => {
              const activeAg = agreements.find(
                (a) => a.customerId === item.uid && (a.status === 'aprobado' || a.status === 'pendiente')
              );
              return (
                <Card key={item.uid} className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedClientUid(item.uid)}
                    className="flex w-full items-start justify-between gap-2 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={item.maxOverdueDays >= 30 ? 'danger' : item.maxOverdueDays >= 7 ? 'warning' : 'info'}>
                          {item.maxOverdueDays} día(s) de atraso
                        </Badge>
                        {item.maxOverdueDays >= 60 && <Badge tone="danger">Revisión dueño</Badge>}
                        {activeAg && (
                          <Badge tone={activeAg.status === 'aprobado' ? 'success' : 'warning'}>
                            Acuerdo {activeAg.status} ({formatShortDate(activeAg.promisedDate)})
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1.5 truncate text-sm font-extrabold text-white">{item.name}</p>
                      <p className="text-[11px] text-[#94a3b8]">
                        Más antigua: {formatShortDate(item.oldestDueDate)} · Toca para ver ficha
                      </p>
                    </div>
                    <p className="shrink-0 text-base font-extrabold text-rose-400 tabular-nums">
                      {formatUsdCents(item.totalDebtCents)}
                    </p>
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => (item.legacyAccount ? handleSendWhatsApp(item.legacyAccount) : handleOpenWhatsAppDirect(item))}
                      className="min-h-[44px] rounded-[12px]"
                    >
                      <MessageCircle className="h-4 w-4 text-emerald-400" />
                      <span>WhatsApp</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setAgreementTarget({ uid: item.uid, name: item.name, debtCents: item.totalDebtCents });
                        setAgreementDate(addDaysIso(today, 7));
                        setAgreementNote('');
                      }}
                      className="min-h-[44px] rounded-[12px]"
                    >
                      <Handshake className="h-4 w-4 text-orange-400" />
                      <span>Acuerdo</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setWaiveTarget({ uid: item.uid, name: item.name });
                        setWaiveReason('');
                      }}
                      className="min-h-[44px] rounded-[12px]"
                    >
                      <ShieldOff className="h-4 w-4 text-sky-400" />
                      <span>Eximir</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={dossierLoadingUid === item.uid}
                      onClick={() => handleDownloadDossier(item.uid, item.name)}
                      className="min-h-[44px] rounded-[12px]"
                    >
                      <FileDown className="h-4 w-4 text-slate-200" />
                      <span>Expediente</span>
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      )}

      {tab === 'agenda' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5">
              {(['hoy', '7', '30'] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHorizon(h)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                    horizon === h ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
                  }`}
                >
                  {h === 'hoy' ? 'Hoy' : `${h} días`}
                </button>
              ))}
            </div>
          </div>

          {agendaAccounts.length === 0 ? (
            <EmptyState title="Sin vencimientos próximos" description="No hay cuentas por vencer en este horizonte." />
          ) : (
            agendaAccounts.map((acc) => (
              <Card key={acc.customerId} className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <p className="text-sm font-extrabold text-white">{acc.customerName}</p>
                  <p className="text-[#94a3b8]">
                    Debe <strong className="text-orange-300 tabular-nums">{formatMoney(acc.currentDebt)}</strong> · Vence {formatShortDate(acc.paymentDueDate)}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => handleSendWhatsApp(acc)}>
                  <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
                  <span>WhatsApp</span>
                </Button>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === 'promesas' && (
        <div className="space-y-3">
          {agreements.length === 0 && promises.length === 0 ? (
            <EmptyState
              title="Sin acuerdos de pago"
              description="Cuando un cliente proponga una fecha de acuerdo o tú crees uno, aparecerá aquí."
            />
          ) : (
            <>
              {agreements.map((ag) => (
                <Card key={ag.id} className="space-y-2.5 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-extrabold text-white">
                        {ag.customerName}
                        {ag.proposedAmountUsdCents > 0 ? ` · ${formatUsdCents(ag.proposedAmountUsdCents)}` : ''}
                      </p>
                      <p className="text-[#94a3b8]">
                        Fecha propuesta: <strong className="text-white">{formatShortDate(ag.promisedDate)}</strong>
                        {ag.note ? ` · ${ag.note}` : ''}
                      </p>
                    </div>
                    <Badge
                      tone={
                        ag.status === 'aprobado' || ag.status === 'cumplido'
                          ? 'success'
                          : ag.status === 'rechazado' || ag.status === 'incumplido'
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      {ag.status}
                    </Badge>
                  </div>
                  {ag.status === 'pendiente' && (
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => handleReviewAgreement(ag, 'aprobado')}
                        className="min-h-[44px] rounded-[12px]"
                      >
                        Aprobar y pausar avisos
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => handleReviewAgreement(ag, 'rechazado')}
                        className="min-h-[44px] rounded-[12px]"
                      >
                        Rechazar
                      </Button>
                    </div>
                  )}
                </Card>
              ))}

              {promises.map((p) => (
                <Card key={p.id} className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="text-sm font-extrabold text-white">{p.customerName} · {formatMoney(p.promisedAmountUsd)}</p>
                    <p className="text-[#94a3b8]">Prometió pagar el {formatShortDate(p.promisedDate)} {p.note ? `· ${p.note}` : ''}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={p.status === 'cumplida' ? 'success' : p.status === 'incumplida' ? 'danger' : 'warning'}>
                      {p.status}
                    </Badge>
                    {p.status === 'pendiente' && (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await updateDoc(doc(db, 'payment_promises', p.id), { status: 'cumplida' });
                            toast.success('Promesa marcada como cumplida');
                          }}
                        >
                          Cumplió
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            await updateDoc(doc(db, 'payment_promises', p.id), { status: 'incumplida' });
                            toast.info('Promesa marcada como incumplida');
                          }}
                        >
                          Incumplió
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              ))}
            </>
          )}
        </div>
      )}

      {tab === 'mensajes' && (
        <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-extrabold text-white">
                <Bell className="h-4 w-4 text-orange-400" />
                Escalera de cumplimiento y cobranza (editable)
              </h3>
              <p className="text-xs text-[#94a3b8]">
                Todo automático y registrado. Un pago “En revisión” o un acuerdo aprobado detienen la escalera. Nada legal se envía solo.
              </p>
            </div>
            <Button variant="primary" size="sm" loading={runningAuto} onClick={handleRunServerReminders}>
              <Play className="h-4 w-4" />
              <span>Evaluar hoy</span>
            </Button>
          </div>

          <form onSubmit={handleSaveComplianceCfg} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <Input
                label="Día bloqueo crédito/bono"
                type="number"
                value={String(complianceCfg.dayBlockNewCreditAndBonus)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, dayBlockNewCreditAndBonus: Number(e.target.value) })
                }
              />
              <Input
                label="Día cargo fijo y gym en pausa"
                type="number"
                value={String(complianceCfg.dayFixedFeeAndGymPause)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, dayFixedFeeAndGymPause: Number(e.target.value) })
                }
              />
              <Input
                label="Cargo fijo único (USD)"
                type="number"
                step="0.25"
                value={(complianceCfg.fixedLateFeeUsdCents / 100).toFixed(2)}
                onChange={(e) =>
                  setComplianceCfg({
                    ...complianceCfg,
                    fixedLateFeeUsdCents: Math.max(0, Math.round(Number(e.target.value) * 100)),
                  })
                }
              />
              <Input
                label="Día descuento puntos"
                type="number"
                value={String(complianceCfg.dayPointsPenalty)}
                onChange={(e) => setComplianceCfg({ ...complianceCfg, dayPointsPenalty: Number(e.target.value) })}
              />
              <Input
                label="% puntos perdidos"
                type="number"
                value={String(complianceCfg.pointsPenaltyPercent)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, pointsPenaltyPercent: Number(e.target.value) })
                }
              />
              <Input
                label="Día baja de nivel"
                type="number"
                value={String(complianceCfg.dayTierDowngrade)}
                onChange={(e) => setComplianceCfg({ ...complianceCfg, dayTierDowngrade: Number(e.target.value) })}
              />
              <Input
                label="Día aviso formal y suspensión"
                type="number"
                value={String(complianceCfg.dayFormalNoticeAndSuspend)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, dayFormalNoticeAndSuspend: Number(e.target.value) })
                }
              />
              <Input
                label="Día solo contado y revisión"
                type="number"
                value={String(complianceCfg.dayCashOnlyAndOwnerReview)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, dayCashOnlyAndOwnerReview: Number(e.target.value) })
                }
              />
              <Input
                label="Bronce: máx. créditos activos"
                type="number"
                value={String(complianceCfg.bronzeMaxActiveCredits)}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, bronzeMaxActiveCredits: Number(e.target.value) })
                }
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                checked={complianceCfg.bronzeRequiresFirstInstallmentUpfront}
                onChange={(e) =>
                  setComplianceCfg({ ...complianceCfg, bronzeRequiresFirstInstallmentUpfront: e.target.checked })
                }
                className="h-4 w-4 accent-[#f97316]"
              />
              <span>Nivel Bronce paga la 1.ª cuota al inscribirse</span>
            </label>
            <Button type="submit" variant="primary" loading={savingCfg} className="min-h-[48px] w-full rounded-[14px]">
              Guardar parámetros de la escalera
            </Button>
          </form>
        </Card>
      )}

      {/* Eximir BottomSheet (motivo obligatorio) */}
      <BottomSheet
        open={Boolean(waiveTarget)}
        onClose={() => setWaiveTarget(null)}
        title={waiveTarget ? `Eximir · ${waiveTarget.name}` : 'Eximir'}
      >
        <form onSubmit={handleWaiveSubmit} className="space-y-4 text-xs">
          <p className="text-[#94a3b8]">
            Al eximir, se condona el cargo fijo de $1 en cuotas pendientes y se reactiva inmediatamente el acceso al gimnasio. Toda exención queda registrada en auditoría.
          </p>
          <Input
            label="Motivo de la exención (obligatorio)"
            placeholder="Ej: Cliente justificó emergencia médica y pagará el viernes"
            value={waiveReason}
            onChange={(e) => setWaiveReason(e.target.value)}
            required
          />
          <Button
            type="submit"
            variant="primary"
            loading={waiveBusy}
            disabled={waiveReason.trim().length < 4}
            className="min-h-[48px] w-full rounded-[14px]"
          >
            Confirmar exención y reactivar acceso
          </Button>
        </form>
      </BottomSheet>

      {/* Crear Acuerdo de Pago BottomSheet */}
      <BottomSheet
        open={Boolean(agreementTarget)}
        onClose={() => setAgreementTarget(null)}
        title={agreementTarget ? `Acuerdo · ${agreementTarget.name}` : 'Acuerdo de pago'}
      >
        <form onSubmit={handleCreateAgreement} className="space-y-4 text-xs">
          <p className="text-[#94a3b8]">
            Aprobar un acuerdo pausa los recordatorios y detiene la escalera hasta la fecha acordada. Si se incumple, la escalera continúa automáticamente.
          </p>
          <Input
            label="Fecha límite del acuerdo"
            type="date"
            min={today}
            value={agreementDate}
            onChange={(e) => setAgreementDate(e.target.value)}
            required
          />
          <Input
            label="Nota / detalle (opcional)"
            placeholder="Ej: Acordó abonar 50% el lunes y resto el viernes"
            value={agreementNote}
            onChange={(e) => setAgreementNote(e.target.value)}
          />
          <Button
            type="submit"
            variant="primary"
            loading={agreementBusy}
            className="min-h-[48px] w-full rounded-[14px]"
          >
            Aprobar acuerdo de pago
          </Button>
        </form>
      </BottomSheet>

      {/* Ficha rápida del cliente atrasado */}
      {(() => {
        const selected = selectedClientUid ? overdueClients.find((c) => c.uid === selectedClientUid) || null : null;
        const clientInsts = selected
          ? installments
              .filter((i) => i.customerId === selected.uid && i.status !== 'pagada' && i.remainingUsdCents > 0)
              .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
          : [];
        return (
          <BottomSheet
            open={Boolean(selected)}
            onClose={() => setSelectedClientUid(null)}
            title={selected?.name || 'Ficha de cartera'}
          >
            {selected && (
              <div className="space-y-4 text-xs tabular-nums">
                <p className="text-xs text-[#94a3b8]">
                  {selected.maxOverdueDays} día(s) de atraso · {selected.phone || 'Sin teléfono'}
                </p>
                <div className="flex items-center justify-between rounded-[16px] border border-rose-500/35 bg-rose-500/10 p-4">
                  <div>
                    <p className="text-[11px] font-semibold text-rose-200">Total vencido / por cobrar</p>
                    <p className="mt-0.5 text-2xl font-extrabold text-white">
                      {formatUsdCents(selected.totalDebtCents)}
                    </p>
                  </div>
                  <Badge tone={selected.maxOverdueDays > 30 ? 'danger' : 'warning'}>
                    Desde {formatShortDate(selected.oldestDueDate)}
                  </Badge>
                </div>

                {clientInsts.length > 0 && (
                  <div className="space-y-2">
                    <p className="font-extrabold text-white">Cuotas pendientes ({clientInsts.length})</p>
                    {clientInsts.map((inst) => (
                      <div
                        key={inst.id}
                        className="flex items-center justify-between rounded-[12px] border border-[#1e293b] bg-[#090b10] px-3 py-2.5"
                      >
                        <div>
                          <p className="font-bold text-white">
                            Cuota {inst.installmentNumber}/{inst.totalInstallments}
                          </p>
                          <p className="text-[11px] text-[#94a3b8]">Vence {formatShortDate(inst.dueDate)}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-extrabold text-rose-300">{formatUsdCents(inst.remainingUsdCents)}</p>
                          <Badge tone={inst.dueDate < today ? 'danger' : 'warning'}>
                            {inst.dueDate < today ? 'Vencida' : 'Pendiente'}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {selected.legacyAccount && selected.legacyAccount.currentDebt > 0 && (
                  <div className="flex items-center justify-between rounded-[12px] border border-[#1e293b] bg-[#090b10] px-3 py-2.5">
                    <div>
                      <p className="font-bold text-white">Fiado anterior</p>
                      <p className="text-[11px] text-[#94a3b8]">
                        Vence {formatShortDate(selected.legacyAccount.paymentDueDate)}
                      </p>
                    </div>
                    <p className="font-extrabold text-amber-300">{formatMoney(selected.legacyAccount.currentDebt)}</p>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 pt-2">
                  {onCobrar && (
                    <Button
                      variant="primary"
                      onClick={() => {
                        setSelectedClientUid(null);
                        onCobrar();
                      }}
                      className="min-h-[48px] w-full rounded-[14px]"
                    >
                      <DollarSign className="h-4 w-4" />
                      <span>Cobrar</span>
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    onClick={() => {
                      if (selected.legacyAccount) {
                        handleSendWhatsApp(selected.legacyAccount);
                      } else {
                        handleOpenWhatsAppDirect(selected);
                      }
                    }}
                    className="min-h-[48px] w-full rounded-[14px]"
                  >
                    <MessageCircle className="h-4 w-4 text-emerald-400" />
                    <span>WhatsApp</span>
                  </Button>
                </div>
              </div>
            )}
          </BottomSheet>
        );
      })()}
    </div>
  );
};
