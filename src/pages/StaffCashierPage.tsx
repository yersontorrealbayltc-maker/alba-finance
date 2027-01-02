import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { addDoc, collection, doc, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import {
  Bell,
  CheckCircle2,
  ClipboardCheck,
  Home,
  MessageCircle,
  Plus,
  Search,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import {
  DEFAULT_CREDIT_CONFIG,
  type FiadoAccount,
  type GymCreditConfig,
  type PaymentMethod,
  type UserProfile,
} from '../types';
import {
  logCollectionReminder,
  registerFiadoAtomic,
  registerPaymentAtomic,
  reviewClientVerification,
} from '../services/firestoreService';
import { albaCreditApi, type AvailableOfferDto } from '../services/albaCreditClient';
import {
  addDaysIso,
  buildWhatsAppReminderUrl,
  computePeriodKey,
  evaluateDelinquency,
  formatMoney,
  formatShortDate,
  todayIsoDate,
} from '../utils/financeEngine';
import { Badge, Button, Card, EmptyState, Input, MoneyInput, Skeleton, StatCard, Tabs } from '../components/ui/Primitives';
import { BottomNav, BottomSheet, CoachMark, Modal } from '../components/ui/Overlays';
import { useToast } from '../components/ui/ToastProvider';
import { useOnlineStatus } from '../components/OfflineBanner';
import { ShiftClosingPanel } from '../components/staff/ShiftClosingPanel';
import { StaffBankVerificationPanel } from '../components/staff/StaffBankVerificationPanel';
import { SIMULATION_DEFAULT_RULE_VERSION, type CreditProfile } from '../../shared/albaCredit/types';
import { computeMaxUsableBonusCents, getEffectiveBonusBalanceCents } from '../../shared/albaCredit/levelsEngine';
import { computeUnifiedPlanQuote, getTierSurchargeBps } from '../../shared/albaCredit/plansEngine';

type StaffTab = 'inicio' | 'clientes' | 'registrar' | 'cobros' | 'turno';
type ClientChip = 'todos' | 'al_dia' | 'por_vencer' | 'vencidos' | 'kyc';
type CobrosSubTab = 'vencidos' | 'hoy' | 'proximos' | 'verificar';
type RegisterMode = 'contado' | 'credito' | 'abono';

interface ServiceItem {
  id: string;
  name: string;
  priceUsd: number;
  modality: 'sesion' | 'semana' | 'mensualidad';
  active: boolean;
}

interface CashShiftDoc {
  id: string;
  actorUid: string;
  actorEmail: string;
  date: string;
  openingFloatUsd: number;
  status: 'abierta' | 'cerrada';
  openedAt: string;
  closedAt?: string;
}

const DEFAULT_SERVICES: ServiceItem[] = [
  { id: 'svc_sesion', name: 'Sesión individual', priceUsd: 1.5, modality: 'sesion', active: true },
  { id: 'svc_semana', name: 'Plan semanal', priceUsd: 5.0, modality: 'semana', active: true },
  { id: 'svc_mes', name: 'Mensualidad', priceUsd: 18.0, modality: 'mensualidad', active: true },
];

const STAFF_COACH_STEPS = [
  { title: 'Abre tu caja al iniciar turno', body: 'En Inicio presiona Abrir caja y registra tu fondo inicial antes de cobrar.' },
  { title: 'Venta rápida en 2 toques', body: 'El botón central ➕ Registrar permite cobrar de contado, vender a crédito o registrar abonos.' },
  { title: 'Cobros, promesas y cierre', body: 'En Cobros verificas transferencias bancarias y registras promesas de pago. Cierra tu turno al terminar.' },
];

export const StaffCashierPage: React.FC = () => {
  const { firebaseUser, loading, effectiveRole } = useAuth();
  const toast = useToast();
  const online = useOnlineStatus();

  const [tab, setTab] = useState<StaffTab>('inicio');
  const [clientChip, setClientChip] = useState<ClientChip>('todos');
  const [cobrosSubTab, setCobrosSubTab] = useState<CobrosSubTab>('vencidos');
  const [search, setSearch] = useState('');

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [accounts, setAccounts] = useState<FiadoAccount[]>([]);
  const [creditProfiles, setCreditProfiles] = useState<CreditProfile[]>([]);
  const [config, setConfig] = useState<GymCreditConfig>(DEFAULT_CREDIT_CONFIG);
  const [services, setServices] = useState<ServiceItem[]>(DEFAULT_SERVICES);
  const [openShift, setOpenShift] = useState<CashShiftDoc | null>(null);
  const [todayOps, setTodayOps] = useState<{ id: string; label: string; amount: number; time: string }[]>([]);

  // Opening shift modal
  const [openShiftModal, setOpenShiftModal] = useState(false);
  const [openingFloat, setOpeningFloat] = useState('0');
  const [openingBusy, setOpeningBusy] = useState(false);

  // Verificar entrada (privacy-safe: green/red only, zero debt amounts)
  const [accessQuery, setAccessQuery] = useState('');
  const [accessResults, setAccessResults] = useState<
    Array<{ uid: string; fullName: string; idNumber: string; gymAccessStatus: 'al_dia' | 'en_pausa' }>
  >([]);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessSearched, setAccessSearched] = useState(false);

  // Client detail sheet
  const [selectedClient, setSelectedClient] = useState<UserProfile | null>(null);

  // Quick Register state
  const [regMode, setRegMode] = useState<RegisterMode>('contado');
  const [regCustomerUid, setRegCustomerUid] = useState('');
  const [regServiceId, setRegServiceId] = useState(DEFAULT_SERVICES[0].id);
  const [regMethod, setRegMethod] = useState<PaymentMethod>('efectivo');
  const [regInstallments, setRegInstallments] = useState(1);
  const [regUseBonus, setRegUseBonus] = useState(false);
  const [regAbonoAmount, setRegAbonoAmount] = useState('');
  const [regBusy, setRegBusy] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<{ customerName: string; phone: string; summary: string; amount: number } | null>(null);
  const [regAvailableOffers, setRegAvailableOffers] = useState<AvailableOfferDto[]>([]);
  const [regSelectedOfferId, setRegSelectedOfferId] = useState<string>('');
  const [regCustomAmountMode, setRegCustomAmountMode] = useState(false);
  const [regCustomAmountUsd, setRegCustomAmountUsd] = useState('');
  const [regCustomReason, setRegCustomReason] = useState('');

  // Payment promise modal
  const [promiseTarget, setPromiseTarget] = useState<FiadoAccount | null>(null);
  const [promiseDate, setPromiseDate] = useState(addDaysIso(todayIsoDate(), 3));
  const [promiseAmount, setPromiseAmount] = useState('');
  const [promiseNote, setPromiseNote] = useState('');
  const [promiseBusy, setPromiseBusy] = useState(false);

  // CoachMark
  const [coachOpen, setCoachOpen] = useState(false);

  const uid = firebaseUser?.uid || null;

  useEffect(() => {
    if (!regCustomerUid || regMode !== 'contado' || !online) {
      setRegAvailableOffers([]);
      setRegSelectedOfferId('');
      return;
    }
    let cancelled = false;
    albaCreditApi
      .getAvailableOffers(regCustomerUid)
      .then((res) => {
        if (!cancelled) {
          setRegAvailableOffers(res.items || []);
          setRegSelectedOfferId('');
        }
      })
      .catch(() => {
        if (!cancelled) setRegAvailableOffers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [regCustomerUid, regMode, online]);

  useEffect(() => {
    if (loading || !uid) return;
    const key = `alba_tutorial_seen_staff_${uid}`;
    if (!localStorage.getItem(key)) setCoachOpen(true);
  }, [uid, loading]);

  const finishCoach = () => {
    if (uid) localStorage.setItem(`alba_tutorial_seen_staff_${uid}`, '1');
    setCoachOpen(false);
  };

  useEffect(() => {
    if (loading || !uid || (effectiveRole !== 'staff' && effectiveRole !== 'owner')) return;
    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(collection(db, 'users'), (snap) => {
        setUsers(snap.docs.map((d) => d.data() as UserProfile).filter((u) => u.role === 'client'));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'fiado_accounts'), (snap) => {
        setAccounts(snap.docs.map((d) => d.data() as FiadoAccount));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'credit_profiles'), (snap) => {
        setCreditProfiles(snap.docs.map((d) => d.data() as CreditProfile));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(doc(db, 'gym_credit_config', 'default'), (snap) => {
        if (snap.exists()) setConfig({ ...DEFAULT_CREDIT_CONFIG, ...(snap.data() as GymCreditConfig) });
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'service_catalog'), (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ServiceItem, 'id'>) }))
          .filter((s) => s.active !== false);
        if (list.length > 0) setServices(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'cash_shifts'), where('actorUid', '==', uid)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<CashShiftDoc, 'id'>) }))
            .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
          const active = list.find((s) => s.status === 'abierta') || null;
          setOpenShift(active);
        },
        () => {}
      )
    );

    return () => {
      unsubs.forEach((u) => u());
      setUsers([]);
      setAccounts([]);
      setCreditProfiles([]);
      setOpenShift(null);
    };
  }, [uid, effectiveRole, loading]);

  const accountByUid = useMemo(() => {
    const map: Record<string, FiadoAccount> = {};
    accounts.forEach((a) => { map[a.customerId] = a; });
    return map;
  }, [accounts]);

  const creditProfileByUid = useMemo(() => {
    const map: Record<string, CreditProfile> = {};
    creditProfiles.forEach((p) => { map[p.customerId] = p; });
    return map;
  }, [creditProfiles]);

  const today = todayIsoDate();

  const filteredClients = useMemo(() => {
    return users.filter((u) => {
      const acc = accountByUid[u.uid];
      const del = acc ? evaluateDelinquency(acc, config) : { overdueDays: 0 };
      if (clientChip === 'kyc' && u.verificationStatus !== 'pendiente') return false;
      if (clientChip === 'vencidos' && del.overdueDays <= 0) return false;
      if (clientChip === 'por_vencer' && !(acc && acc.currentDebt > 0 && del.overdueDays === 0)) return false;
      if (clientChip === 'al_dia' && acc && acc.currentDebt > 0) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return u.fullName.toLowerCase().includes(q) || u.idNumber.toLowerCase().includes(q) || u.phone.includes(q);
      }
      return true;
    });
  }, [users, accountByUid, config, clientChip, search]);

  const overdueAccounts = useMemo(
    () => accounts.filter((a) => a.currentDebt > 0 && evaluateDelinquency(a, config).overdueDays > 0),
    [accounts, config]
  );
  const dueTodayAccounts = useMemo(
    () => accounts.filter((a) => a.currentDebt > 0 && a.paymentDueDate === today),
    [accounts, today]
  );
  const upcomingAccounts = useMemo(
    () => accounts.filter((a) => a.currentDebt > 0 && a.paymentDueDate && a.paymentDueDate > today),
    [accounts, today]
  );
  const pendingKycCount = useMemo(() => users.filter((u) => u.verificationStatus === 'pendiente').length, [users]);

  if (loading) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 px-4 py-8">
        <Skeleton className="h-32" />
        <Skeleton className="h-48" />
      </main>
    );
  }
  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole !== 'staff' && effectiveRole !== 'owner') return <Navigate to="/mi-credito" replace />;

  const activeService = services.find((s) => s.id === regServiceId) || services[0];
  const regCustomer = users.find((u) => u.uid === regCustomerUid) || null;
  const regAccount = regCustomerUid ? accountByUid[regCustomerUid] : null;
  const regCreditProfile = regCustomerUid ? creditProfileByUid[regCustomerUid] : null;
  const regBonusAvailableCents = regCreditProfile
    ? getEffectiveBonusBalanceCents({
        profile: regCreditProfile,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      }).availableBonusCents
    : 0;
  const regMaxBonusForServiceCents = computeMaxUsableBonusCents({
    amountCents: Math.round(activeService.priceUsd * 100),
    availableBonusCents: regBonusAvailableCents,
  }).maxUsableCents;
  const regBonusAppliedCents = regUseBonus ? regMaxBonusForServiceCents : 0;

  const regEffectiveModality: 'mensualidad' | 'semana' =
    activeService.modality === 'semana' ? 'semana' : 'mensualidad';
  const regEffectiveInstallments: 1 | 2 =
    regEffectiveModality === 'semana' ? 1 : regInstallments === 1 ? 1 : 2;
  const regTierId = regCreditProfile?.tierId || 'bronce';
  const regUnifiedQuote = computeUnifiedPlanQuote({
    serviceModality: regEffectiveModality,
    tierId: regTierId,
    installmentCount: regEffectiveInstallments,
    startDateIso: today,
    bonusRequestedCents: regBonusAppliedCents,
    ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
  });
  const regDueDates = regUnifiedQuote.installments.map((i) => i.dueDate);
  const regCreditPreview = {
    cashPriceCents: regUnifiedQuote.cashPriceCents,
    bonusAppliedCents: regUnifiedQuote.bonusAppliedCents,
    downPaymentPercent: regUnifiedQuote.downPaymentPercent,
    downPaymentCents: regUnifiedQuote.downPaymentCents,
    financedPrincipalCents: regUnifiedQuote.financedPrincipalCents,
    financingFeeBps: regUnifiedQuote.surchargeBps,
    financingFeeCents: regUnifiedQuote.surchargeCents,
    totalFinancedCents: regUnifiedQuote.laterTotalCents,
    totalCustomerPayableCents: regUnifiedQuote.totalPayableCents,
    installments: regUnifiedQuote.installments,
  };

  const handleOpenShift = async () => {
    if (!online) {
      toast.error('Sin conexión', 'No puedes abrir caja sin conexión.');
      return;
    }
    setOpeningBusy(true);
    try {
      await addDoc(collection(db, 'cash_shifts'), {
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
        date: today,
        openingFloatUsd: Math.max(0, Number(openingFloat) || 0),
        status: 'abierta',
        openedAt: new Date().toISOString(),
      });
      setOpenShiftModal(false);
      toast.success('Caja abierta', `Fondo inicial registrado: ${formatMoney(Number(openingFloat) || 0)}`);
    } catch (err) {
      toast.error('No se pudo abrir caja', err instanceof Error ? err.message : '');
    } finally {
      setOpeningBusy(false);
    }
  };

  const handleQuickRegister = async () => {
    if (!online) {
      toast.error('Sin conexión', 'No se permite registrar dinero sin conexión.');
      return;
    }
    if (!regCustomer) {
      toast.warning('Selecciona un cliente');
      return;
    }
    setRegBusy(true);
    try {
      if (regMode === 'contado') {
        const selectedOffer = regAvailableOffers.find((o) => o.id === regSelectedOfferId) || null;
        if (regCustomAmountMode) {
          const customUsd = Number(String(regCustomAmountUsd).replace(',', '.'));
          if (!Number.isFinite(customUsd) || customUsd <= 0) {
            throw new Error('Ingresa un monto USD válido mayor a 0.');
          }
          if (regCustomReason.trim().length < 4) {
            throw new Error('Escribe un motivo obligatorio (mín. 4 caracteres) para Otro monto.');
          }
          const sale = await albaCreditApi.recordCashSale({
            customerId: regCustomer.uid,
            serviceName: activeService.name,
            serviceModality: activeService.modality,
            amountUsdCents: Math.round(customUsd * 100),
            paymentMethod: regMethod,
            customAmountMode: true,
            customReason: regCustomReason.trim(),
          });
          setRegCustomAmountMode(false);
          setRegCustomAmountUsd('');
          setRegCustomReason('');
          if (sale.pendingOwnerApproval) {
            setTodayOps((prev) => [
              {
                id: String(Date.now()),
                label: `Pendiente dueño · ${regCustomer.fullName} (${activeService.name})`,
                amount: customUsd,
                time: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }),
              },
              ...prev,
            ]);
            toast.info(
              'Enviado a aprobación del dueño',
              'Otro monto quedó pendiente de revisión. Los días se activarán al aprobarse.'
            );
            return;
          }
        } else if (selectedOffer) {
          const sale = await albaCreditApi.recordCashSale({
            customerId: regCustomer.uid,
            serviceName: selectedOffer.name,
            serviceModality: selectedOffer.serviceModality,
            amountUsdCents: selectedOffer.specialPriceUsdCents,
            paymentMethod: regMethod,
            offerId: selectedOffer.id,
          });
          const paidUsd = selectedOffer.specialPriceUsdCents / 100;
          setRegSelectedOfferId('');
          setTodayOps((prev) => [
            {
              id: String(Date.now()),
              label: `Oferta · ${regCustomer.fullName} (${selectedOffer.name})`,
              amount: paidUsd,
              time: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }),
            },
            ...prev,
          ]);
          setLastReceipt({
            customerName: regCustomer.fullName,
            phone: regCustomer.phone,
            summary: `Oferta especial: ${selectedOffer.name} (${selectedOffer.durationDays} días)`,
            amount: paidUsd,
          });
          toast.success(
            'Oferta de contado registrada',
            sale.upgraded && sale.tierId
              ? `+${sale.pointsEarned ?? 0} pts · ¡Cliente subió a ${sale.tierId.toUpperCase()}!`
              : `+${sale.pointsEarned ?? 0} pts · ${selectedOffer.durationDays} días activados.`
          );
        } else {
          const sale = await albaCreditApi.recordCashSale({
            customerId: regCustomer.uid,
            serviceName: activeService.name,
            serviceModality: activeService.modality,
            amountUsdCents: Math.round(activeService.priceUsd * 100),
            paymentMethod: regMethod,
          });
          setTodayOps((prev) => [{ id: String(Date.now()), label: `Contado · ${regCustomer.fullName} (${activeService.name})`, amount: activeService.priceUsd, time: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }) }, ...prev]);
          setLastReceipt({ customerName: regCustomer.fullName, phone: regCustomer.phone, summary: `Venta de contado: ${activeService.name}`, amount: activeService.priceUsd });
          toast.success(
            'Venta de contado registrada',
            sale.upgraded && sale.tierId
              ? `+${sale.pointsEarned ?? 0} pts · ¡Cliente subió a ${sale.tierId.toUpperCase()}!`
              : `+${sale.pointsEarned ?? 0} pts acreditados automáticamente.`
          );
        }
      } else if (regMode === 'credito') {
        if (activeService.modality === 'sesion') {
          toast.error('Solo contado', 'La sesión individual ($1.50) es solo de contado.');
          return;
        }
        const dueDates = regDueDates;
        const idemKey = `POS_CR_${regCustomer.uid}_${regEffectiveModality}_${regEffectiveInstallments}_${today}_${regBonusAppliedCents}`;
        await albaCreditApi.originateContract({
          customerId: regCustomer.uid,
          serviceModality: regEffectiveModality,
          servicePeriodKey: computePeriodKey(regEffectiveModality),
          cashPriceCents: Math.round(activeService.priceUsd * 100),
          installmentCount: regEffectiveInstallments,
          dueDates,
          bonusAppliedCents: regBonusAppliedCents,
          acceptedByCustomerAt: new Date().toISOString(),
          idempotencyKey: idemKey,
        });
        const totalUsd = regCreditPreview.totalFinancedCents / 100;
        setRegUseBonus(false);
        setTodayOps((prev) => [{ id: String(Date.now()), label: `Crédito · ${regCustomer.fullName} (${activeService.name})`, amount: totalUsd, time: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }) }, ...prev]);
        setLastReceipt({
          customerName: regCustomer.fullName,
          phone: regCustomer.phone,
          summary: `Crédito ${activeService.name} (${regInstallments} cuota/s cada 15d · +${(regCreditPreview.financingFeeBps / 100).toFixed(1)}%${regBonusAppliedCents > 0 ? ` · 🎁 Bono -${formatMoney(regBonusAppliedCents / 100)}` : ''})`,
          amount: totalUsd,
        });
        toast.success('Venta a crédito registrada');
      } else {
        const amt = Number(regAbonoAmount);
        if (!regAccount || !Number.isFinite(amt) || amt <= 0) {
          throw new Error('Ingresa un monto de abono válido para un cliente con saldo.');
        }
        await registerPaymentAtomic({
          customerId: regAccount.customerId,
          amount: amt,
          paymentMethod: regMethod,
          actorUid: firebaseUser.uid,
          actorEmail: firebaseUser.email || '',
          actorRole: effectiveRole,
          config,
          notes: 'Abono registrado en caja',
        });
        setRegAbonoAmount('');
        setTodayOps((prev) => [{ id: String(Date.now()), label: `Abono · ${regCustomer.fullName}`, amount: amt, time: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }) }, ...prev]);
        setLastReceipt({ customerName: regCustomer.fullName, phone: regCustomer.phone, summary: `Abono recibido (${regMethod})`, amount: amt });
        toast.success('Abono registrado');
      }
    } catch (err) {
      toast.error('No se pudo registrar', err instanceof Error ? err.message : '');
    } finally {
      setRegBusy(false);
    }
  };

  const handleSavePromise = async () => {
    if (!promiseTarget || !online) return;
    const amt = Number(promiseAmount) || promiseTarget.currentDebt;
    setPromiseBusy(true);
    try {
      await addDoc(collection(db, 'payment_promises'), {
        customerId: promiseTarget.customerId,
        customerName: promiseTarget.customerName,
        promisedDate: promiseDate,
        promisedAmountUsd: amt,
        note: promiseNote.trim(),
        status: 'pendiente',
        createdBy: firebaseUser.uid,
        createdByEmail: firebaseUser.email || '',
        createdAt: new Date().toISOString(),
      });
      setPromiseTarget(null);
      setPromiseNote('');
      toast.success('Promesa de pago registrada');
    } catch (err) {
      toast.error('Error guardando promesa', err instanceof Error ? err.message : '');
    } finally {
      setPromiseBusy(false);
    }
  };

  const handleRemind = async (acc: FiadoAccount) => {
    const del = evaluateDelinquency(acc, config);
    const { url, message } = buildWhatsAppReminderUrl(acc.customerPhone, acc.customerName, acc.currentDebt, 'Saldo pendiente', acc.paymentDueDate);
    try {
      await logCollectionReminder({
        account: acc,
        channel: 'whatsapp',
        stage: del.stageLabel,
        message,
        sentBy: firebaseUser.uid,
      });
      window.open(url, '_blank', 'noopener,noreferrer');
      toast.success('Recordatorio enviado');
    } catch {
      toast.error('No se pudo registrar el recordatorio');
    }
  };

  const handleCloseShiftRecord = async () => {
    if (!openShift) return;
    try {
      await updateDoc(doc(db, 'cash_shifts', openShift.id), {
        status: 'cerrada',
        closedAt: new Date().toISOString(),
      });
      toast.success('Caja cerrada correctamente');
    } catch {
      // ignore if already closed
    }
  };

  const handleAccessCheck = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setAccessLoading(true);
    setAccessSearched(true);
    try {
      const res = await albaCreditApi.checkGymAccess(accessQuery.trim());
      setAccessResults(res.results);
    } catch (err) {
      toast.error('No se pudo verificar entrada', err instanceof Error ? err.message : '');
    } finally {
      setAccessLoading(false);
    }
  };

  const bottomItems = [
    { id: 'inicio' as const, label: 'Inicio', icon: Home },
    { id: 'clientes' as const, label: 'Clientes', icon: Users },
    { id: 'registrar' as const, label: 'Registrar', icon: Plus, elevated: true },
    { id: 'cobros' as const, label: 'Cobros', icon: Bell, dot: overdueAccounts.length > 0 },
    { id: 'turno' as const, label: 'Turno', icon: ClipboardCheck },
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 pb-28 pt-5 sm:px-6 md:pb-10">
      <div className="hidden items-center justify-between gap-3 md:flex">
        <div>
          <Badge tone={openShift ? 'success' : 'warning'}>
            {openShift ? `Caja abierta · Fondo ${formatMoney(openShift.openingFloatUsd)}` : 'Caja cerrada'}
          </Badge>
          <h1 className="mt-1 text-2xl font-extrabold text-white">Caja y Recepción</h1>
        </div>
        <Tabs items={bottomItems.map((b) => ({ id: b.id, label: b.label }))} active={tab} onChange={setTab} />
      </div>

      {/* TAB 1: INICIO */}
      {tab === 'inicio' && (
        <div className="animate-alba-tab space-y-4">
          {/* Verificar entrada — privacidad garantizada: SOLO verde (al día) o rojo (en pausa), sin montos */}
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-white">Verificar entrada al gimnasio</h2>
                <p className="text-[11px] text-[#94a3b8]">
                  Solo muestra estado de acceso (verde o rojo), nunca montos ni deudas frente a terceros.
                </p>
              </div>
              <Badge tone="info">Privado</Badge>
            </div>
            <form onSubmit={handleAccessCheck} className="flex gap-2">
              <input
                type="text"
                value={accessQuery}
                onChange={(e) => setAccessQuery(e.target.value)}
                placeholder="Buscar por nombre o cédula..."
                className="min-h-[48px] flex-1 rounded-[12px] border border-[#1e293b] bg-[#090b10] px-3.5 text-sm text-white placeholder:text-slate-500 focus:border-[#f97316] focus:outline-none"
              />
              <Button type="submit" variant="primary" loading={accessLoading} className="min-h-[48px] rounded-[12px] px-4">
                Verificar
              </Button>
            </form>
            {accessSearched && (
              <div className="space-y-2">
                {accessResults.length === 0 ? (
                  <p className="text-xs text-[#94a3b8]">No se encontraron clientes con esa búsqueda.</p>
                ) : (
                  accessResults.map((c) => {
                    const ok = c.gymAccessStatus === 'al_dia';
                    return (
                      <div
                        key={c.uid}
                        className={`flex items-center justify-between gap-3 rounded-[14px] border p-3.5 ${
                          ok
                            ? 'border-emerald-500/40 bg-emerald-500/15'
                            : 'border-rose-500/50 bg-rose-500/15'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-extrabold text-white">{c.fullName}</p>
                          {c.idNumber && <p className="text-[11px] text-slate-300">C.I. {c.idNumber}</p>}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={`rounded-full px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide ${
                              ok ? 'bg-emerald-500 text-slate-950' : 'bg-rose-500 text-white'
                            }`}
                          >
                            {ok ? 'Al día' : 'En pausa'}
                          </span>
                          {ok && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={async () => {
                                try {
                                  const res = await albaCreditApi.checkInClient(c.uid);
                                  if (res.sessionDeducted) {
                                    toast.success('Entrada registrada', `Sesión descontada (${res.usesRemaining ?? 0} restantes).`);
                                  } else if (res.allowed) {
                                    toast.success('Entrada verificada', `${c.fullName} puede pasar.`);
                                  } else {
                                    toast.warning('Acceso en pausa', res.reason || 'Pasar por administración.');
                                  }
                                } catch (err) {
                                  toast.error('Error registrando entrada', err instanceof Error ? err.message : '');
                                }
                              }}
                              className="min-h-[36px] rounded-[10px]"
                            >
                              Entrada
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </Card>

          <Card className="flex flex-wrap items-center justify-between gap-4 border-orange-500/30 bg-orange-500/10">
            <div>
              <Badge tone={openShift ? 'success' : 'warning'}>
                {openShift ? 'Caja abierta' : 'Caja cerrada'}
              </Badge>
              <h2 className="mt-1.5 text-lg font-extrabold text-white">
                {openShift ? `Turno iniciado con ${formatMoney(openShift.openingFloatUsd)}` : 'Abre tu caja para iniciar turno'}
              </h2>
              <p className="text-xs text-[#94a3b8]">Fecha operativa: {formatShortDate(today)}</p>
            </div>
            {!openShift ? (
              <Button variant="primary" onClick={() => setOpenShiftModal(true)}>
                <Wallet className="h-4 w-4" />
                <span>Abrir caja</span>
              </Button>
            ) : (
              <Button variant="primary" onClick={() => setTab('registrar')}>
                <Plus className="h-4 w-4" />
                <span>Nueva venta / abono</span>
              </Button>
            )}
          </Card>

          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="Cuentas vencidas" value={String(overdueAccounts.length)} tone={overdueAccounts.length > 0 ? 'rose' : 'default'} onClick={() => { setTab('cobros'); setCobrosSubTab('vencidos'); }} />
            <StatCard label="Vencen hoy" value={String(dueTodayAccounts.length)} tone="orange" onClick={() => { setTab('cobros'); setCobrosSubTab('hoy'); }} />
            <StatCard label="KYC por validar" value={String(pendingKycCount)} onClick={() => { setTab('clientes'); setClientChip('kyc'); }} />
          </div>

          <Card className="space-y-3">
            <h3 className="text-sm font-extrabold text-white">Tus operaciones de hoy ({todayOps.length})</h3>
            {todayOps.length === 0 ? (
              <p className="text-xs text-[#94a3b8]">Aún no registras cobros o ventas en esta sesión.</p>
            ) : (
              <div className="space-y-2">
                {todayOps.map((op) => (
                  <div key={op.id} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-xs">
                    <span><strong className="text-white">{op.label}</strong> · {op.time}</span>
                    <strong className="text-emerald-400 tabular-nums">{formatMoney(op.amount)}</strong>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: CLIENTES */}
      {tab === 'clientes' && (
        <div className="animate-alba-tab space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre, cédula o teléfono..."
              className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#0f172a] pl-10 pr-4 text-sm text-white"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'todos', label: 'Todos' },
                { id: 'al_dia', label: 'Al día' },
                { id: 'por_vencer', label: 'Por vencer' },
                { id: 'vencidos', label: 'Vencidos' },
                { id: 'kyc', label: `KYC pendiente (${pendingKycCount})` },
              ] as const
            ).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setClientChip(c.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                  clientChip === c.id ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          {filteredClients.length === 0 ? (
            <EmptyState title="Sin clientes" description="No hay clientes que coincidan con este filtro." />
          ) : (
            <div className="space-y-2.5">
              {filteredClients.slice(0, 30).map((u) => {
                const acc = accountByUid[u.uid];
                const del = acc ? evaluateDelinquency(acc, config) : { overdueDays: 0 };
                return (
                  <Card key={u.uid} onClick={() => setSelectedClient(u)} className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-extrabold text-white">{u.fullName}</p>
                      <p className="text-xs text-[#94a3b8]">{u.idNumber} · {u.phone}</p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="text-sm font-extrabold text-orange-300">
                        {acc && acc.currentDebt > 0 ? `Debe ${formatMoney(acc.currentDebt)}` : 'Al día'}
                      </p>
                      {u.verificationStatus === 'pendiente' ? (
                        <Badge tone="warning" className="mt-1">KYC pendiente</Badge>
                      ) : del.overdueDays > 0 ? (
                        <Badge tone="danger" className="mt-1">{del.overdueDays}d atraso</Badge>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: REGISTRAR (POS rápido en pocos toques) */}
      {tab === 'registrar' && (
        <div className="animate-alba-tab space-y-4">
          {lastReceipt ? (
            <Card className="space-y-4 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
              <h2 className="text-lg font-extrabold text-white">Operación registrada</h2>
              <p className="text-sm text-[#94a3b8]">
                {lastReceipt.customerName} · {lastReceipt.summary} · <strong className="text-white">{formatMoney(lastReceipt.amount)}</strong>
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <a
                  href={`https://wa.me/${lastReceipt.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hola ${lastReceipt.customerName}, confirmamos tu operación en Alba Fitness: ${lastReceipt.summary} por ${formatMoney(lastReceipt.amount)}. ¡Gracias!`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="press-scale flex min-h-[48px] items-center justify-center gap-2 rounded-[14px] border border-emerald-500/40 bg-emerald-500/15 text-sm font-bold text-emerald-200"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>Enviar recibo por WhatsApp</span>
                </a>
                <Button variant="primary" onClick={() => setLastReceipt(null)}>
                  Nueva venta
                </Button>
              </div>
            </Card>
          ) : (
            <Card className="space-y-4">
              <Tabs
                items={[
                  { id: 'contado', label: 'Venta contado' },
                  { id: 'credito', label: 'Venta crédito' },
                  { id: 'abono', label: 'Abono' },
                ]}
                active={regMode}
                onChange={setRegMode}
              />

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-300">Cliente *</label>
                <select
                  value={regCustomerUid}
                  onChange={(e) => setRegCustomerUid(e.target.value)}
                  className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
                >
                  <option value="">Selecciona un cliente...</option>
                  {users.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {u.fullName} ({u.idNumber})
                    </option>
                  ))}
                </select>
              </div>

              {regMode !== 'abono' ? (
                <>
                  <div>
                    <p className="mb-2 text-xs font-semibold text-slate-300">Catálogo de servicios (precio oficial fijo)</p>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {services.map((svc) => (
                        <button
                          key={svc.id}
                          type="button"
                          onClick={() => {
                            setRegServiceId(svc.id);
                            setRegSelectedOfferId('');
                          }}
                          className={`press-scale rounded-2xl border p-3.5 text-left transition ${
                            !regSelectedOfferId && activeService.id === svc.id
                              ? 'border-[#f97316] bg-orange-500/15 text-white'
                              : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                          }`}
                        >
                          <p className="text-xs font-bold">{svc.name}</p>
                          <p className="mt-1 text-base font-extrabold text-orange-300 tabular-nums">{formatMoney(svc.priceUsd)}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {regMode === 'contado' && regCustomerUid && (
                    <div className="space-y-3">
                      {regAvailableOffers.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-bold uppercase tracking-wider text-[#f97316]">
                            🏷️ Ofertas vigentes para este cliente
                          </p>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {regAvailableOffers.map((offer) => {
                              const picked = !regCustomAmountMode && regSelectedOfferId === offer.id;
                              return (
                                <button
                                  key={offer.id}
                                  type="button"
                                  onClick={() => {
                                    setRegCustomAmountMode(false);
                                    setRegSelectedOfferId(picked ? '' : offer.id);
                                  }}
                                  className={`press-scale flex items-center justify-between gap-2 rounded-2xl border p-3 text-left transition ${
                                    picked
                                      ? 'border-[#f97316] bg-orange-500/15 text-white'
                                      : 'border-orange-500/30 bg-[#090b10] text-slate-200 hover:border-[#f97316]/70'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="truncate text-xs font-extrabold">{offer.name}</p>
                                    <p className="text-[11px] text-[#94a3b8]">
                                      {offer.durationDays} {offer.serviceModality === 'sesion' ? 'sesión' : 'días'} · hasta {offer.endDate}
                                    </p>
                                  </div>
                                  <div className="shrink-0 text-right tabular-nums">
                                    <span className="block text-[10px] text-[#94a3b8] line-through">
                                      {formatMoney(offer.regularPriceUsdCents / 100)}
                                    </span>
                                    <span className="text-sm font-extrabold text-[#f97316]">
                                      {formatMoney(offer.specialPriceUsdCents / 100)}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-bold text-slate-200">Otro monto (requiere aprobación)</p>
                            <p className="text-[11px] text-[#94a3b8]">
                              Solo para excepciones. Queda pendiente del dueño antes de activar días.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setRegCustomAmountMode((v) => !v);
                              setRegSelectedOfferId('');
                            }}
                            className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                              regCustomAmountMode
                                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                                : 'border-[#334155] bg-[#0f172a] text-slate-300'
                            }`}
                          >
                            {regCustomAmountMode ? 'Cancelar' : 'Otro monto'}
                          </button>
                        </div>

                        {regCustomAmountMode && (
                          <div className="space-y-2.5 border-t border-[#1e293b] pt-2.5">
                            <MoneyInput
                              label="Monto USD a cobrar *"
                              value={regCustomAmountUsd}
                              onChange={setRegCustomAmountUsd}
                            />
                            <Input
                              label="Motivo obligatorio *"
                              placeholder="Ej. Descuento acordado con el dueño por referido"
                              value={regCustomReason}
                              onChange={(e) => setRegCustomReason(e.target.value)}
                            />
                            <p className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                              ⚠️ Este cobro quedará en <strong>Pendiente de aprobación</strong>. No activará días de membresía hasta que el dueño lo apruebe.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {regMode === 'credito' && (
                    <div className="space-y-3">
                      {activeService.modality === 'sesion' ? (
                        <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                          <span>La sesión individual ($1.50) es solo de contado.</span>
                          <Button size="sm" variant="primary" onClick={() => setRegMode('contado')}>
                            Cambiar a contado
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div>
                            <p className="mb-1.5 text-xs font-semibold text-slate-300">
                              Plan de cuotas fijas ({regEffectiveModality === 'mensualidad' ? 'días 14 y 28' : 'día 7'})
                            </p>
                            {regEffectiveModality === 'mensualidad' ? (
                              <div className="grid grid-cols-2 gap-2">
                                {([1, 2] as const).map((n) => {
                                  const feeBps = getTierSurchargeBps(regTierId, n, SIMULATION_DEFAULT_RULE_VERSION);
                                  return (
                                    <button
                                      key={n}
                                      type="button"
                                      onClick={() => setRegInstallments(n)}
                                      className={`min-h-[54px] rounded-xl border px-2 py-2 text-center transition-colors duration-[250ms] ${
                                        regEffectiveInstallments === n
                                          ? 'border-[#f97316] bg-orange-500/15 text-white'
                                          : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                                      }`}
                                    >
                                      <span className="block text-xs font-extrabold">
                                        Inicial + {n} cuota{n > 1 ? 's' : ''}
                                      </span>
                                      <span className="block text-[10px] text-orange-300 tabular-nums">
                                        {n === 1 ? 'Día 14' : 'Días 14 y 28'} · +{(feeBps / 100).toFixed(1)}%
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="rounded-xl border border-[#f97316] bg-orange-500/15 px-3 py-2.5 text-center text-xs">
                                <strong className="text-white">Semana: Inicial + 1 cuota (día 7)</strong>
                                <span className="ml-2 text-orange-300 tabular-nums">
                                  +{(getTierSurchargeBps(regTierId, 1, SIMULATION_DEFAULT_RULE_VERSION) / 100).toFixed(1)}%
                                </span>
                              </div>
                            )}
                          </div>

                          {/* Real-time unified plan breakdown */}
                          <div className="space-y-1.5 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-xs tabular-nums">
                            <div className="flex justify-between">
                              <span className="font-bold text-orange-300">
                                Hoy pagas (Inicial {regCreditPreview.downPaymentPercent}%)
                              </span>
                              <strong className="text-sm font-extrabold text-[#f97316]">
                                {formatMoney(regCreditPreview.downPaymentCents / 100)}
                              </strong>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-[#94a3b8]">
                                Luego ({regEffectiveInstallments} cuota{regEffectiveInstallments > 1 ? 's' : ''})
                              </span>
                              <strong className="text-white">
                                {formatMoney(regCreditPreview.totalFinancedCents / 100)}
                              </strong>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-[#94a3b8]">Total</span>
                              <strong className="text-sm font-extrabold text-white">
                                {formatMoney(regCreditPreview.totalCustomerPayableCents / 100)}
                              </strong>
                            </div>
                            <div className="flex justify-between text-[11px]">
                              <span className="text-[#94a3b8]">
                                Recargo +{(regCreditPreview.financingFeeBps / 100).toFixed(1)}% sobre {formatMoney(regCreditPreview.financedPrincipalCents / 100)}
                              </span>
                              <strong className="text-emerald-400">
                                Solo {formatMoney(regCreditPreview.financingFeeCents / 100)} más que de contado
                              </strong>
                            </div>
                            <div className="space-y-1 border-t border-[#1e293b] pt-2">
                              <p className="text-[11px] font-bold text-[#94a3b8]">Fechas fijas del plan:</p>
                              {regCreditPreview.installments.map((inst) => (
                                <div key={inst.installmentNumber} className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="text-slate-300">Cuota {inst.installmentNumber}</span>
                                  <span className="font-bold text-white">
                                    {formatShortDate(inst.dueDate)} · {formatMoney(inst.amountUsdCents / 100)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </>
                      )}

                      {regCustomer && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-xs">
                              <p className="font-extrabold text-amber-200">
                                🎁 Bono de regalo disponible: {formatMoney(regBonusAvailableCents / 100)}
                              </p>
                              <p className="text-[11px] text-amber-100/80">
                                Descuento opcional (máx. 50%: {formatMoney(regMaxBonusForServiceCents / 100)} en este plan). No limita el crédito.
                              </p>
                            </div>
                            {regMaxBonusForServiceCents > 0 && (
                              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-400/40 bg-[#090b10] px-2.5 py-1.5 text-xs font-bold text-white">
                                <input
                                  type="checkbox"
                                  checked={regUseBonus}
                                  onChange={(e) => setRegUseBonus(e.target.checked)}
                                  className="h-4 w-4 accent-[#f97316]"
                                />
                                <span>Usar -{formatMoney(regMaxBonusForServiceCents / 100)}</span>
                              </label>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <MoneyInput
                  label={`Monto del abono (deuda actual: ${formatMoney(regAccount?.currentDebt || 0)})`}
                  value={regAbonoAmount}
                  onChange={setRegAbonoAmount}
                />
              )}

              {regMode !== 'credito' && (
                <div>
                  <p className="mb-2 text-xs font-semibold text-slate-300">Método de pago</p>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'efectivo', label: 'Efectivo' },
                        { id: 'pago_movil', label: 'Pago móvil' },
                        { id: 'transferencia', label: 'Transferencia' },
                        { id: 'zelle', label: 'Divisas / Zelle' },
                        { id: 'binance', label: 'Punto / Otros' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setRegMethod(m.id)}
                        className={`min-h-[42px] rounded-xl border text-xs font-bold ${
                          regMethod === m.id ? 'border-[#f97316] bg-orange-500/15 text-white' : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <Button
                variant="primary"
                loading={regBusy}
                disabled={!online || !regCustomerUid}
                onClick={handleQuickRegister}
                className="w-full"
              >
                {regMode === 'contado'
                  ? regCustomAmountMode
                    ? `Enviar a aprobación (${formatMoney(Number(String(regCustomAmountUsd).replace(',', '.')) || 0)})`
                    : regSelectedOfferId
                      ? (() => {
                          const o = regAvailableOffers.find((item) => item.id === regSelectedOfferId);
                          return o ? `Confirmar oferta (${formatMoney(o.specialPriceUsdCents / 100)})` : `Confirmar (${formatMoney(activeService.priceUsd)})`;
                        })()
                      : `Confirmar (${formatMoney(activeService.priceUsd)})`
                  : regMode === 'credito'
                    ? 'Confirmar venta a crédito'
                    : 'Confirmar abono'}
              </Button>
            </Card>
          )}
        </div>
      )}

      {/* TAB 4: COBROS */}
      {tab === 'cobros' && (
        <div className="animate-alba-tab space-y-4">
          <Tabs
            items={[
              { id: 'vencidos', label: 'Vencidos', badge: overdueAccounts.length },
              { id: 'hoy', label: 'Hoy', badge: dueTodayAccounts.length },
              { id: 'proximos', label: 'Próximos', badge: upcomingAccounts.length },
              { id: 'verificar', label: 'Por verificar' },
            ]}
            active={cobrosSubTab}
            onChange={setCobrosSubTab}
          />

          {cobrosSubTab === 'verificar' ? (
            <StaffBankVerificationPanel />
          ) : (
            (() => {
              const list =
                cobrosSubTab === 'vencidos'
                  ? overdueAccounts
                  : cobrosSubTab === 'hoy'
                    ? dueTodayAccounts
                    : upcomingAccounts;
              if (list.length === 0) {
                return <EmptyState title="Sin cuentas en esta lista" description="No hay cobros pendientes en esta categoría." />;
              }
              return (
                <div className="space-y-2.5">
                  {list.map((acc) => (
                    <Card key={acc.customerId} className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs">
                        <p className="text-sm font-extrabold text-white">{acc.customerName}</p>
                        <p className="text-[#94a3b8]">
                          Debe <strong className="text-orange-300 tabular-nums">{formatMoney(acc.currentDebt)}</strong> · Vence {formatShortDate(acc.paymentDueDate)}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            setRegCustomerUid(acc.customerId);
                            setRegMode('abono');
                            setRegAbonoAmount(String(acc.currentDebt));
                            setTab('registrar');
                          }}
                        >
                          Cobrar
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => handleRemind(acc)}>
                          Recordar
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPromiseTarget(acc);
                            setPromiseAmount(String(acc.currentDebt));
                          }}
                        >
                          Promesa
                        </Button>
                      </div>
                    </Card>
                  ))}
                </div>
              );
            })()
          )}
        </div>
      )}

      {/* TAB 5: TURNO */}
      {tab === 'turno' && (
        <div className="animate-alba-tab space-y-4">
          {openShift && (
            <Card className="flex flex-wrap items-center justify-between gap-3 border-emerald-500/30 bg-emerald-500/10">
              <div className="text-xs">
                <Badge tone="success">Turno abierto</Badge>
                <p className="mt-1 text-sm font-bold text-white">Fondo inicial: {formatMoney(openShift.openingFloatUsd)}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={handleCloseShiftRecord}>
                Marcar caja como cerrada
              </Button>
            </Card>
          )}
          <ShiftClosingPanel />
        </div>
      )}

      {/* Client Quick Sheet */}
      <BottomSheet
        open={selectedClient !== null}
        onClose={() => setSelectedClient(null)}
        title={selectedClient?.fullName || 'Cliente'}
      >
        {selectedClient && (
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 space-y-1">
              <p><strong>Cédula:</strong> {selectedClient.idNumber}</p>
              <p><strong>Teléfono:</strong> {selectedClient.phone}</p>
              <p><strong>KYC:</strong> <span className="uppercase">{selectedClient.verificationStatus}</span></p>
              <p><strong>Deuda actual:</strong> {formatMoney(accountByUid[selectedClient.uid]?.currentDebt || 0)}</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setRegCustomerUid(selectedClient.uid);
                  setRegMode('contado');
                  setSelectedClient(null);
                  setTab('registrar');
                }}
              >
                Registrar venta
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setRegCustomerUid(selectedClient.uid);
                  setRegMode('abono');
                  setSelectedClient(null);
                  setTab('registrar');
                }}
              >
                Cobrar abono
              </Button>
            </div>
            {selectedClient.verificationStatus === 'pendiente' && (
              effectiveRole === 'owner' ? (
                <div className="grid grid-cols-2 gap-2 border-t border-[#1e293b] pt-3">
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      await reviewClientVerification({
                        customerId: selectedClient.uid,
                        status: 'rechazado',
                        reviewerUid: firebaseUser.uid,
                        reviewerEmail: firebaseUser.email || '',
                        config,
                      });
                      toast.info('KYC rechazado');
                      setSelectedClient(null);
                    }}
                  >
                    Rechazar KYC
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      await reviewClientVerification({
                        customerId: selectedClient.uid,
                        status: 'aprobado',
                        reviewerUid: firebaseUser.uid,
                        reviewerEmail: firebaseUser.email || '',
                        config,
                      });
                      toast.success('Identidad aprobada');
                      setSelectedClient(null);
                    }}
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span>Aprobar KYC</span>
                  </Button>
                </div>
              ) : (
                <p className="border-t border-[#1e293b] pt-3 text-xs text-amber-200">
                  🔒 La verificación de identidad (selfie) es exclusiva del dueño.
                </p>
              )
            )}
          </div>
        )}
      </BottomSheet>

      {/* Open Cash Shift Modal */}
      <Modal open={openShiftModal} onClose={() => setOpenShiftModal(false)} title="Abrir caja del turno">
        <div className="space-y-4">
          <MoneyInput label="Fondo inicial en caja (USD)" value={openingFloat} onChange={setOpeningFloat} />
          <Button variant="primary" loading={openingBusy} disabled={!online} onClick={handleOpenShift} className="w-full">
            Confirmar apertura de caja
          </Button>
        </div>
      </Modal>

      {/* Payment Promise Modal */}
      <Modal open={promiseTarget !== null} onClose={() => setPromiseTarget(null)} title="Registrar promesa de pago">
        <div className="space-y-4">
          <p className="text-xs text-[#94a3b8]">
            Cliente: <strong className="text-white">{promiseTarget?.customerName}</strong>
          </p>
          <Input label="Fecha prometida" type="date" value={promiseDate} onChange={(e) => setPromiseDate(e.target.value)} />
          <MoneyInput label="Monto prometido (USD)" value={promiseAmount} onChange={setPromiseAmount} />
          <Input label="Nota (opcional)" value={promiseNote} onChange={(e) => setPromiseNote(e.target.value)} placeholder="Ej. Paga al cobrar el viernes" />
          <Button variant="primary" loading={promiseBusy} disabled={!online} onClick={handleSavePromise} className="w-full">
            Guardar promesa
          </Button>
        </div>
      </Modal>

      <CoachMark open={coachOpen} steps={STAFF_COACH_STEPS} onFinish={finishCoach} />
      <BottomNav items={bottomItems} active={tab} onChange={setTab} />
    </main>
  );
};
