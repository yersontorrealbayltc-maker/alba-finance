import React, { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { Bell, CheckCircle2, MessageCircle, Play } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import { logCollectionReminder } from '../../services/firestoreService';
import type { FiadoAccount, GymCreditConfig } from '../../types';
import { buildWhatsAppReminderUrl, evaluateDelinquency, formatMoney, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { Badge, Button, Card, EmptyState, Tabs } from '../ui/Primitives';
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

type ColTab = 'agenda' | 'morosos' | 'promesas' | 'mensajes';

interface Props {
  accounts: FiadoAccount[];
  config: GymCreditConfig;
}

export const OwnerCollectionsModule: React.FC<Props> = ({ accounts, config }) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<ColTab>('agenda');
  const [horizon, setHorizon] = useState<'hoy' | '7' | '30'>('7');
  const [promises, setPromises] = useState<PaymentPromiseDoc[]>([]);
  const [runningAuto, setRunningAuto] = useState(false);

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

  const openAccounts = accounts.filter((a) => a.currentDebt > 0);
  const morosos = openAccounts.filter((a) => evaluateDelinquency(a, config).overdueDays > 0);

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
      <Tabs
        items={[
          { id: 'agenda', label: 'Agenda', badge: agendaAccounts.length },
          { id: 'morosos', label: 'Morosos', badge: morosos.length },
          { id: 'promesas', label: 'Promesas', badge: promises.filter((p) => p.status === 'pendiente').length },
          { id: 'mensajes', label: 'Mensajes y reglas' },
        ]}
        active={tab}
        onChange={setTab}
      />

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
            <Button size="sm" variant="primary" loading={runningAuto} onClick={handleRunServerReminders}>
              <Play className="h-3.5 w-3.5" />
              <span>Enviar avisos automáticos</span>
            </Button>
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

      {tab === 'morosos' && (
        morosos.length === 0 ? (
          <EmptyState icon={<CheckCircle2 className="h-8 w-8 text-emerald-400" />} title="Cero morosidad" description="Todos tus clientes están al día." />
        ) : (
          <div className="space-y-2.5">
            {morosos.map((acc) => {
              const del = evaluateDelinquency(acc, config);
              return (
                <Card key={acc.customerId} className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <Badge tone="danger">{del.overdueDays} días de retraso</Badge>
                    <p className="mt-1 text-sm font-extrabold text-white">{acc.customerName}</p>
                    <p className="text-[#94a3b8]">Debe <strong className="text-rose-300 tabular-nums">{formatMoney(acc.currentDebt)}</strong></p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => handleSendWhatsApp(acc)}>
                    <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Recordar</span>
                  </Button>
                </Card>
              );
            })}
          </div>
        )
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
    </div>
  );
};
