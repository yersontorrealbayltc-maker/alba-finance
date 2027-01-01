import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { Bell, CheckCircle2, DollarSign, MessageCircle, Play } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { logCollectionReminder } from '../../services/firestoreService';
import type { FiadoAccount, GymCreditConfig, UserProfile } from '../../types';
import type { CreditInstallment } from '../../../shared/albaCredit/types';
import type { AgingBuckets } from '../../../shared/albaCredit/financeMetricsEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { buildWhatsAppReminderUrl, evaluateDelinquency, formatMoney, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { Badge, Button, Card, EmptyState, Tabs } from '../ui/Primitives';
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
  const [runningAuto, setRunningAuto] = useState(false);
  const [selectedClientUid, setSelectedClientUid] = useState<string | null>(null);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'payment_promises'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentPromiseDoc, 'id'>) }));
        list.sort((a, b) => a.promisedDate.localeCompare(b.promisedDate));
        setPromises(list);
      },
      () => {}
    );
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
      const res = await albaCreditApi.runScheduledReminders();
      toast.success('Recordatorios internos ejecutados', `${res.sentCount} enviados, ${res.skippedCount} omitidos (pagados o ya avisados hoy).`);
    } catch (err) {
      toast.error('No se pudieron ejecutar recordatorios', err instanceof Error ? err.message : '');
    } finally {
      setRunningAuto(false);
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
            <span>Enviar avisos</span>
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
          { id: 'morosos', label: 'Atrasados', badge: overdueClients.length },
          { id: 'agenda', label: 'Agenda', badge: agendaAccounts.length },
          { id: 'promesas', label: 'Promesas', badge: promises.filter((p) => p.status === 'pendiente').length },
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
            {overdueClients.map((item) => (
              <Card key={item.uid} className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedClientUid(item.uid)}
                  className="flex w-full items-start justify-between gap-2 text-left"
                >
                  <div className="min-w-0">
                    <Badge tone={item.maxOverdueDays > 30 ? 'danger' : item.maxOverdueDays > 7 ? 'warning' : 'info'}>
                      {item.maxOverdueDays} día(s) de atraso
                    </Badge>
                    <p className="mt-1.5 truncate text-sm font-extrabold text-white">{item.name}</p>
                    <p className="text-[11px] text-[#94a3b8]">
                      Vencido desde {formatShortDate(item.oldestDueDate)} · Toca para ver ficha
                    </p>
                  </div>
                  <p className="shrink-0 text-base font-extrabold text-rose-400 tabular-nums">
                    {formatUsdCents(item.totalDebtCents)}
                  </p>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  {onCobrar && (
                    <Button size="sm" variant="primary" onClick={onCobrar} className="min-h-[44px] rounded-[12px]">
                      <DollarSign className="h-4 w-4" />
                      <span>Cobrar</span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => (item.legacyAccount ? handleSendWhatsApp(item.legacyAccount) : handleOpenWhatsAppDirect(item))}
                    className="min-h-[44px] rounded-[12px]"
                  >
                    <MessageCircle className="h-4 w-4 text-emerald-400" />
                    <span>WhatsApp</span>
                  </Button>
                </div>
              </Card>
            ))}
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
        promises.length === 0 ? (
          <EmptyState title="Sin promesas de pago" description="Las promesas registradas en caja aparecerán aquí." />
        ) : (
          <div className="space-y-2.5">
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
          </div>
        )
      )}

      {tab === 'mensajes' && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-extrabold text-white">
                <Bell className="h-4 w-4 text-orange-400" />
                Reglas de recordatorios automáticos
              </h3>
              <p className="text-xs text-[#94a3b8]">
                Envía avisos internos en la campana 3 y 1 días antes, el día del vencimiento, y 3 y 7 días después (omite cuotas ya pagadas).
              </p>
            </div>
            <Button variant="primary" size="sm" loading={runningAuto} onClick={handleRunServerReminders}>
              <Play className="h-4 w-4" />
              <span>Ejecutar ahora</span>
            </Button>
          </div>
          <div className="grid gap-2 text-xs sm:grid-cols-5">
            {['-3 días', '-1 día', 'Día 0 (Hoy)', '+3 días mora', '+7 días mora'].map((stage) => (
              <div key={stage} className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3 text-center">
                <p className="font-bold text-white">{stage}</p>
                <Badge tone="success" className="mt-1.5">Activo</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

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
