import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Building2,
  CheckCircle2,
  Copy,
  Eye,
  HelpCircle,
  Link2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Unlink,
  Upload,
  Wallet,
  XCircle,
} from 'lucide-react';
import { VE_BANKS, detectBankCode } from '../../../shared/albaCredit/bankCatalog';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import type { BankAccountConfig, PaymentReport } from '../../../shared/albaCredit/types';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { formatShortDate } from '../../utils/financeEngine';
import { Badge, Button, Card, EmptyState, Input, Skeleton } from '../ui/Primitives';
import { BottomSheet, Modal } from '../ui/Overlays';
import { BankLogo } from '../ui/BankLogo';
import { useToast } from '../ui/ToastProvider';

interface BankStatementLine {
  id: string;
  date: string;
  reference: string;
  amountVesCents: number;
  description: string;
  suggestedReportId?: string | null;
  linkedReportId?: string | null;
  status: 'pendiente' | 'vinculado' | 'movimiento_creado';
  createdAt: string;
}

export type PayTab = 'revisar' | 'historial' | 'conciliacion' | 'cuentas';
export type ReviewKindFilter = 'todos' | 'cuotas' | 'contado';
type WizardMethodKind = 'pago_movil' | 'transferencia' | 'binance';

interface Props {
  initialSubTab?: PayTab;
  initialReviewFilter?: ReviewKindFilter;
}

function getMethodTypeLabel(b: Pick<BankAccountConfig, 'accountType'>): string {
  if (b.accountType === 'binance') return 'Binance Pay';
  if (b.accountType === 'pago_movil') return 'Pago móvil';
  if (b.accountType === 'ahorro') return 'Transferencia · Ahorro';
  return 'Transferencia · Corriente';
}

function getLast4OrEmail(b: Pick<BankAccountConfig, 'accountType' | 'accountNumberOrPhone'>): string {
  const raw = (b.accountNumberOrPhone || '').trim();
  if (b.accountType === 'binance') return raw;
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 4) return `•••• ${digits.slice(-4)}`;
  return raw;
}

function buildClientPreviewRows(method: {
  accountType: 'pago_movil' | 'corriente' | 'ahorro' | 'binance';
  bankCode?: string;
  bankName: string;
  accountHolder: string;
  taxOrPersonalId: string;
  accountNumberOrPhone: string;
}): [string, string][] {
  if (method.accountType === 'binance') {
    return [
      ['Correo Binance Pay', method.accountNumberOrPhone],
      ['Titular', method.accountHolder],
      ['Monto USD (ejemplo)', '$5.00'],
    ];
  }
  const bankLabel = method.bankCode ? `${method.bankCode} - ${method.bankName}` : method.bankName;
  return [
    ['Beneficiario', method.accountHolder],
    ['Cédula / RIF', method.taxOrPersonalId],
    ['Banco', bankLabel],
    [method.accountType === 'pago_movil' ? 'Teléfono' : 'Cuenta (20 dígitos)', method.accountNumberOrPhone],
    ['Monto en Bs (ejemplo)', 'Bs. 250.00'],
  ];
}

export const OwnerReconciliationModule: React.FC<Props> = ({ initialSubTab, initialReviewFilter }) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();

  const [subTab, setSubTab] = useState<PayTab>(initialSubTab || 'revisar');
  const [reviewKindFilter, setReviewKindFilter] = useState<ReviewKindFilter>(initialReviewFilter || 'todos');
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountConfig[]>([]);
  const [statementLines, setStatementLines] = useState<BankStatementLine[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Sync subTab & filter when parent changes initialSubTab / initialReviewFilter
  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    if (initialReviewFilter) {
      setReviewKindFilter(initialReviewFilter);
    }
  }, [initialReviewFilter]);

  // Review detail modal & confirmation state
  const [selectedReviewReport, setSelectedReviewReport] = useState<PaymentReport | null>(null);
  const [confirmAction, setConfirmAction] = useState<'approve' | 'reject' | null>(null);
  const [partialUsd, setPartialUsd] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [busy, setBusy] = useState(false);

  // History filter & Reversal modal
  const [histFilter, setHistFilter] = useState<'CONFIRMED' | 'PARTIAL' | 'REJECTED'>('CONFIRMED');
  const [reverseTarget, setReverseTarget] = useState<PaymentReport | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Client preview modal for an existing bank account
  const [previewAccount, setPreviewAccount] = useState<BankAccountConfig | null>(null);

  // 3-step BottomSheet wizard for adding / editing a payment method
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<0 | 1 | 2>(0);
  const [wizardHelpOpen, setWizardHelpOpen] = useState(false);
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [methodKind, setMethodKind] = useState<WizardMethodKind>('pago_movil');
  const [transferSubType, setTransferSubType] = useState<'corriente' | 'ahorro'>('corriente');
  const [label, setLabel] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [holder, setHolder] = useState('');
  const [taxId, setTaxId] = useState('');
  const [accNum, setAccNum] = useState('');
  const [note, setNote] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setLoadingData(true);
    setLoadError(null);
    let doneCount = 0;
    const markLoaded = () => {
      doneCount += 1;
      if (doneCount >= 2) setLoadingData(false);
    };

    const unsubs: (() => void)[] = [];
    unsubs.push(
      onSnapshot(
        collection(db, 'payment_reports'),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as PaymentReport);
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setReports(list);
          markLoaded();
        },
        (err) => {
          setLoadError(err.message || 'No se pudieron cargar los reportes de pago.');
          setLoadingData(false);
        }
      )
    );
    unsubs.push(
      onSnapshot(
        collection(db, 'bank_accounts'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankAccountConfig, 'id'>) }));
          setBankAccounts(list);
          markLoaded();
        },
        (err) => {
          setLoadError(err.message || 'No se pudieron cargar los métodos de pago.');
          setLoadingData(false);
        }
      )
    );
    unsubs.push(
      onSnapshot(
        collection(db, 'bank_statement_lines'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankStatementLine, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setStatementLines(list);
        },
        () => {}
      )
    );
    return () => unsubs.forEach((u) => u());
  }, [reloadNonce]);

  const sortedBanks = useMemo(() => {
    return [...bankAccounts].sort((a, b) => {
      const oa = typeof a.order === 'number' ? a.order : 9999;
      const ob = typeof b.order === 'number' ? b.order : 9999;
      if (oa !== ob) return oa - ob;
      return (a.label || a.bankName).localeCompare(b.label || b.bankName);
    });
  }, [bankAccounts]);

  const bankById = useMemo(() => {
    const map: Record<string, BankAccountConfig> = {};
    for (const b of bankAccounts) map[b.id] = b;
    return map;
  }, [bankAccounts]);

  const pending = reports.filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW');
  const pendingContadoCount = pending.filter((r) => r.paymentKind === 'contado').length;
  const pendingCuotasCount = pending.length - pendingContadoCount;
  const filteredPending = pending.filter((r) => {
    if (reviewKindFilter === 'contado') return r.paymentKind === 'contado';
    if (reviewKindFilter === 'cuotas') return r.paymentKind !== 'contado';
    return true;
  });
  const histList = reports.filter((r) => r.status === histFilter);

  const resolvedAccountType: 'pago_movil' | 'corriente' | 'ahorro' | 'binance' =
    methodKind === 'binance'
      ? 'binance'
      : methodKind === 'pago_movil'
        ? 'pago_movil'
        : transferSubType;

  const detectedCode = useMemo(() => {
    if (methodKind === 'transferencia') {
      return detectBankCode(accNum) || bankCode;
    }
    return bankCode;
  }, [methodKind, accNum, bankCode]);

  const resolvedBankName = useMemo(() => {
    if (methodKind === 'binance') return 'Binance Pay';
    return VE_BANKS[detectedCode] || '';
  }, [methodKind, detectedCode]);

  const resetWizard = useCallback(() => {
    setEditingBankId(null);
    setWizardStep(0);
    setWizardHelpOpen(false);
    setMethodKind('pago_movil');
    setTransferSubType('corriente');
    setLabel('');
    setBankCode('');
    setHolder('');
    setTaxId('');
    setAccNum('');
    setNote('');
    setFieldErrors({});
  }, []);

  const openAddWizard = () => {
    resetWizard();
    setWizardOpen(true);
  };

  const openEditWizard = (b: BankAccountConfig) => {
    setEditingBankId(b.id);
    setWizardHelpOpen(false);
    if (b.accountType === 'binance') {
      setMethodKind('binance');
    } else if (b.accountType === 'pago_movil') {
      setMethodKind('pago_movil');
    } else {
      setMethodKind('transferencia');
      setTransferSubType(b.accountType === 'ahorro' ? 'ahorro' : 'corriente');
    }
    setLabel(b.label || b.bankName);
    setBankCode(b.bankCode || detectBankCode(b.accountNumberOrPhone) || '');
    setHolder(b.accountHolder || '');
    setTaxId(b.taxOrPersonalId === 'N/A' ? '' : b.taxOrPersonalId || '');
    setAccNum(b.accountNumberOrPhone || '');
    setNote(b.instructions || '');
    setFieldErrors({});
    setWizardStep(1);
    setWizardOpen(true);
  };

  const validateStep2 = (): boolean => {
    const errs: Record<string, string> = {};
    if (label.trim().length < 2) {
      errs.label = 'Escribe un nombre visible (ej. Banco Venezuela sede Chivacoa).';
    }
    if (holder.trim().length < 2) {
      errs.holder = 'Ingresa el nombre del titular.';
    }
    if (methodKind === 'binance') {
      const email = accNum.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errs.accNum = 'Ingresa un correo válido de Binance Pay.';
      }
    } else {
      if (!detectedCode || !VE_BANKS[detectedCode]) {
        errs.bankCode = 'Selecciona un banco venezolano válido.';
      }
      if (taxId.trim().length < 4) {
        errs.taxId = 'Ingresa la cédula o RIF (ej. V-12345678 o J-123456789).';
      }
      const digits = accNum.replace(/\D/g, '');
      if (methodKind === 'pago_movil') {
        if (digits.length < 10 || digits.length > 12) {
          errs.accNum = 'Ingresa un teléfono venezolano válido (ej. 04121234567).';
        }
      } else {
        if (digits.length !== 20) {
          errs.accNum = `La cuenta debe tener exactamente 20 dígitos (llevas ${digits.length}).`;
        }
      }
    }
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSaveMethod = async () => {
    if (!firebaseUser) return;
    if (!validateStep2()) {
      setWizardStep(1);
      return;
    }
    setBusy(true);
    try {
      const cleanAccNum =
        methodKind === 'binance' ? accNum.trim() : accNum.replace(/\D/g, '');
      const nextOrder = editingBankId
        ? bankById[editingBankId]?.order ?? sortedBanks.length
        : sortedBanks.length;

      const payload = {
        label: label.trim(),
        bankCode: methodKind === 'binance' ? '' : detectedCode,
        bankName: methodKind === 'binance' ? 'Binance Pay' : resolvedBankName,
        accountHolder: holder.trim(),
        taxOrPersonalId: methodKind === 'binance' ? 'N/A' : taxId.trim(),
        accountNumberOrPhone: cleanAccNum,
        accountType: resolvedAccountType,
        currency: methodKind === 'binance' ? ('USD' as const) : ('VES' as const),
        instructions: note.trim(),
        order: nextOrder,
        updatedBy: firebaseUser.uid,
        updatedAt: new Date().toISOString(),
      };
      if (editingBankId) {
        await updateDoc(doc(db, 'bank_accounts', editingBankId), payload);
      } else {
        await addDoc(collection(db, 'bank_accounts'), { ...payload, active: true });
      }
      toast.success('Método guardado');
      setWizardOpen(false);
      resetWizard();
    } catch (err) {
      toast.error('Error guardando método', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleMoveOrder = async (index: number, direction: -1 | 1) => {
    if (!firebaseUser) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= sortedBanks.length) return;
    const current = sortedBanks[index];
    const swap = sortedBanks[targetIdx];
    const now = new Date().toISOString();
    setBusy(true);
    try {
      await Promise.all([
        updateDoc(doc(db, 'bank_accounts', current.id), {
          order: targetIdx,
          updatedBy: firebaseUser.uid,
          updatedAt: now,
        }),
        updateDoc(doc(db, 'bank_accounts', swap.id), {
          order: index,
          updatedBy: firebaseUser.uid,
          updatedAt: now,
        }),
      ]);
      toast.info('Orden actualizado');
    } catch (err) {
      toast.error('No se pudo cambiar el orden', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async (rep: PaymentReport) => {
    setBusy(true);
    try {
      const customCents =
        rep.paymentKind !== 'contado' && partialUsd.trim()
          ? Math.round(Number(partialUsd) * 100)
          : undefined;
      await albaCreditApi.confirmPaymentReport(rep.id, customCents);
      setPartialUsd('');
      setConfirmAction(null);
      setSelectedReviewReport(null);
      toast.success(
        'Pago aprobado',
        rep.paymentKind === 'contado'
          ? `Pago de contado Ref. ${rep.referenceNumber} aprobado. Ingreso registrado, período activo y puntos sumados.`
          : `Ref. ${rep.referenceNumber} acreditada. Deuda actualizada y puntos sumados.`
      );
    } catch (err) {
      toast.error('No se pudo aprobar', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (rep: PaymentReport) => {
    if (rejectReason.trim().length < 5) {
      toast.warning('Indica un motivo de rechazo (mínimo 5 caracteres)');
      return;
    }
    setBusy(true);
    try {
      await albaCreditApi.rejectPaymentReport(rep.id, rejectReason.trim());
      setRejectReason('');
      setConfirmAction(null);
      setSelectedReviewReport(null);
      toast.info('Reporte rechazado', 'El cliente verá el motivo y podrá reportar de nuevo.');
    } catch (err) {
      toast.error('Error rechazando reporte', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleReverse = async () => {
    if (!reverseTarget || reverseReason.trim().length < 6) {
      toast.warning('Indica un motivo detallado (mínimo 6 caracteres)');
      return;
    }
    setBusy(true);
    try {
      await albaCreditApi.reversePaymentReport(reverseTarget.id, reverseReason.trim());
      setReverseTarget(null);
      setReverseReason('');
      toast.success('Reverso aplicado', 'Asiento compensatorio creado y saldo restaurado.');
    } catch (err) {
      toast.error('No se pudo reversar', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const rows: { date: string; reference: string; amountVesCents: number; description: string }[] = [];
      for (const line of lines) {
        const parts = line.split(/[;,]/).map((s) => s.replace(/^"|"$/g, '').trim());
        if (parts.length < 3) continue;
        const amt = Number(parts[2].replace(',', '.'));
        if (!Number.isFinite(amt) || amt <= 0) continue;
        rows.push({
          date: parts[0],
          reference: parts[1],
          amountVesCents: Math.round(amt * 100),
          description: parts[3] || 'Movimiento bancario CSV',
        });
      }
      if (rows.length === 0) {
        toast.warning('CSV vacío o inválido', 'Usa columnas: fecha, referencia, monto_bs, descripcion');
        return;
      }
      setBusy(true);
      const res = await albaCreditApi.importBankStatement(rows);
      toast.success(
        'Extracto importado',
        `${res.importedCount} líneas (${res.suggestedMatches} coincidencias sugeridas). Ningún pago se confirma automáticamente.`
      );
    } catch (err) {
      toast.error('Error importando CSV', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const tabItems: { id: PayTab; label: string; badge?: number }[] = [
    { id: 'revisar', label: 'Por revisar', badge: pending.length },
    { id: 'historial', label: 'Historial' },
    { id: 'conciliacion', label: 'Conciliación', badge: statementLines.filter((l) => l.status === 'pendiente').length },
    { id: 'cuentas', label: 'Cuentas', badge: bankAccounts.length },
  ];

  const wizardTitle =
    wizardStep === 0
      ? 'Tipo de método'
      : wizardStep === 1
        ? editingBankId
          ? 'Editar método'
          : 'Datos del método'
        : 'Vista previa';

  return (
    <div className="space-y-4">
      {/* 2x2 grid on mobile (never hidden with horizontal scroll), flex row on sm+ */}
      <div
        role="tablist"
        aria-label="Secciones de pagos y conciliación"
        className="grid grid-cols-2 gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-1.5 sm:flex sm:flex-wrap"
      >
        {tabItems.map((item) => {
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(item.id)}
              className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] px-3 text-xs font-extrabold transition-all duration-200 sm:flex-1 ${
                active
                  ? 'bg-[#f97316] text-slate-950 shadow-sm'
                  : 'bg-[#090b10]/60 text-[#94a3b8] hover:text-[#f1f5f9]'
              }`}
            >
              <span className="truncate">{item.label}</span>
              {item.badge !== undefined && item.badge > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                    active ? 'bg-slate-950/20 text-slate-950' : 'bg-[#1e293b] text-[#f1f5f9]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Loading skeleton */}
      {loadingData && (
        <div className="space-y-3">
          <Skeleton className="h-14 w-full rounded-[16px]" />
          <Skeleton className="h-32 w-full rounded-[16px]" />
          <Skeleton className="h-32 w-full rounded-[16px]" />
        </div>
      )}

      {/* Error state with Reintentar */}
      {!loadingData && loadError && (
        <Card className="space-y-3 border-rose-500/40 bg-rose-500/10 p-4 text-center">
          <p className="text-sm font-bold text-rose-200">{loadError}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="mx-auto"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Reintentar</span>
          </Button>
        </Card>
      )}

      {/* TAB 1: POR REVISAR */}
      {!loadingData && !loadError && subTab === 'revisar' && (
        <div className="space-y-4">
          {/* Filter pills: Todos | Cuotas | Contado */}
          <div className="grid grid-cols-3 gap-1.5 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-1">
            {(
              [
                { id: 'todos' as const, label: 'Todos', count: pending.length },
                { id: 'cuotas' as const, label: 'Cuotas', count: pendingCuotasCount },
                { id: 'contado' as const, label: 'Contado', count: pendingContadoCount },
              ]
            ).map((f) => {
              const active = reviewKindFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setReviewKindFilter(f.id)}
                  className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-[12px] px-2 text-xs font-extrabold transition ${
                    active ? 'bg-[#f97316] text-slate-950 shadow-sm' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                  }`}
                >
                  <span>{f.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                      active ? 'bg-slate-950/20 text-slate-950' : 'bg-[#1e293b] text-[#f1f5f9]'
                    }`}
                  >
                    {f.count}
                  </span>
                </button>
              );
            })}
          </div>

          {filteredPending.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-8 w-8 text-emerald-400" />}
              title={
                reviewKindFilter === 'contado'
                  ? 'No hay pagos de contado por revisar'
                  : reviewKindFilter === 'cuotas'
                    ? 'No hay pagos de cuotas por revisar'
                    : 'No hay pagos por revisar'
              }
              description="Todos los reportes en esta categoría están al día."
            />
          ) : (
            <div className="space-y-3">
              {filteredPending.map((rep) => {
                const isContado = rep.paymentKind === 'contado';
                const isInicial = rep.paymentKind === 'inicial';
                const methodLabel =
                  bankById[rep.bankAccountId]?.label ||
                  bankById[rep.bankAccountId]?.bankName ||
                  rep.originBank;
                const modLabel =
                  rep.serviceModality === 'mensualidad'
                    ? 'Mensualidad'
                    : rep.serviceModality === 'semana'
                      ? 'Semana'
                      : 'Sesión';
                return (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => {
                      setSelectedReviewReport(rep);
                      setConfirmAction(null);
                      setPartialUsd('');
                      setRejectReason('');
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4 text-left transition hover:border-[#f97316]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-extrabold text-[#f1f5f9]">{rep.customerName}</p>
                        <Badge tone={isInicial ? 'warning' : isContado ? 'info' : 'neutral'}>
                          {isInicial ? 'Inicial' : isContado ? 'Contado' : 'Cuota'}
                        </Badge>
                        {rep.receiptImageDataUrl && <Badge tone="success">Comprobante</Badge>}
                      </div>
                      {(isContado || isInicial) && rep.serviceModality && (
                        <p className="text-xs font-semibold text-orange-300">
                          {isInicial ? 'Inicial · ' : ''}{modLabel} {rep.servicePeriodKey ? `· ${rep.servicePeriodKey}` : ''}
                        </p>
                      )}
                      <p className="truncate text-xs text-[#94a3b8]">
                        {methodLabel} · Ref. <strong className="text-[#f1f5f9]">{rep.referenceNumber}</strong>
                      </p>
                      <p className="text-[11px] text-[#94a3b8]">{formatShortDate(rep.paymentDate)}</p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-sm font-extrabold text-[#f1f5f9]">
                        {formatUsdCents(rep.expectedAmountUsdCents)}
                      </p>
                      <p className="text-xs text-[#f97316]">{formatVesCents(rep.reportedAmountVesCents)}</p>
                      <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-[#94a3b8]">
                        <span>Revisar</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Review Detail Modal with Confirmation */}
          <Modal
            open={selectedReviewReport !== null}
            onClose={() => {
              if (!busy) {
                setSelectedReviewReport(null);
                setConfirmAction(null);
              }
            }}
            title={
              selectedReviewReport
                ? selectedReviewReport.paymentKind === 'contado'
                  ? 'Revisar pago de contado'
                  : selectedReviewReport.paymentKind === 'inicial'
                    ? 'Revisar pago de inicial'
                    : 'Revisar pago de cuota'
                : ''
            }
          >
            {selectedReviewReport && (() => {
              const rep = selectedReviewReport;
              const isContado = rep.paymentKind === 'contado';
              const isInicial = rep.paymentKind === 'inicial';
              const modLabel =
                rep.serviceModality === 'mensualidad'
                  ? 'Mensualidad'
                  : rep.serviceModality === 'semana'
                    ? 'Semana'
                    : 'Sesión';
              return (
                <div className="space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-extrabold text-[#f1f5f9]">{rep.customerName}</h3>
                    <Badge tone={isInicial ? 'warning' : isContado ? 'info' : 'neutral'}>
                      {isInicial ? 'Inicial' : isContado ? 'Contado' : 'Cuota'}
                    </Badge>
                  </div>

                  {rep.receiptImageDataUrl ? (
                    <img
                      src={rep.receiptImageDataUrl}
                      alt="Comprobante bancario"
                      className="max-h-60 w-full rounded-[16px] border border-[#1e293b] bg-[#090b10] object-contain"
                    />
                  ) : (
                    <div className="flex h-24 flex-col items-center justify-center gap-1 rounded-[16px] border border-[#1e293b] bg-[#090b10] text-[#94a3b8]">
                      <Building2 className="h-5 w-5 text-slate-600" />
                      <span>Sin comprobante adjunto (opcional)</span>
                    </div>
                  )}

                  <div className="space-y-1.5 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4 tabular-nums">
                    {isContado && rep.serviceModality && (
                      <>
                        <div className="flex justify-between gap-2">
                          <span className="text-[#94a3b8]">Servicio</span>
                          <strong className="text-right text-[#f1f5f9]">{modLabel}</strong>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-[#94a3b8]">Período</span>
                          <strong className="text-right text-[#f1f5f9]">{rep.servicePeriodKey || '—'}</strong>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-[#94a3b8]">Método receptor</span>
                      <strong className="text-right text-[#f1f5f9]">
                        {bankById[rep.bankAccountId]?.label ||
                          bankById[rep.bankAccountId]?.bankName ||
                          rep.originBank}
                      </strong>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#94a3b8]">Banco origen</span>
                      <strong className="text-right text-[#f1f5f9]">{rep.originBank}</strong>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#94a3b8]">Referencia</span>
                      <strong className="text-right text-[#f97316]">{rep.referenceNumber}</strong>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#94a3b8]">Fecha de pago</span>
                      <strong
                        className={`text-right ${
                          rep.requiresManualDateReview ? 'text-rose-400' : 'text-[#f1f5f9]'
                        }`}
                      >
                        {formatShortDate(rep.paymentDate)}
                        {rep.requiresManualDateReview ? ' ⚠️' : ''}
                      </strong>
                    </div>
                    {rep.requiresManualDateReview && (
                      <div className="rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-bold text-rose-200">
                        ⚠️ {rep.dateFlagReason || 'Fecha de pago futura o con más de 3 días de antigüedad. Requiere revisión manual.'}
                      </div>
                    )}
                    {(() => {
                      const diffCents = rep.reportedAmountVesCents - rep.expectedAmountVesCents;
                      const isMismatch = Math.abs(diffCents) > 100;
                      return (
                        <>
                          <div className="flex justify-between gap-2">
                            <span className="text-[#94a3b8]">Monto reportado</span>
                            <strong
                              className={`text-right ${
                                isMismatch ? 'text-rose-400 underline decoration-rose-400/60' : 'text-[#f1f5f9]'
                              }`}
                            >
                              {formatVesCents(rep.reportedAmountVesCents)}
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-[#94a3b8]">Esperado</span>
                            <strong className="text-right text-[#f1f5f9]">
                              {formatVesCents(rep.expectedAmountVesCents)} ({formatUsdCents(rep.expectedAmountUsdCents)})
                            </strong>
                          </div>
                          {isMismatch && (
                            <div className="rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-bold text-rose-200">
                              ⚠️ Diferencia de monto: {diffCents > 0 ? '+' : '-'}
                              {formatVesCents(Math.abs(diffCents))} respecto al monto esperado. Verifica el extracto antes de aprobar.
                            </div>
                          )}
                        </>
                      );
                    })()}
                    <div className="flex justify-between gap-2">
                      <span className="text-[#94a3b8]">Tasa BCV</span>
                      <strong className="text-right text-[#94a3b8]">
                        Bs. {rep.appliedBcvRate.toFixed(4)} ({formatShortDate(rep.appliedBcvEffectiveDate)})
                      </strong>
                    </div>
                    {typeof rep.bonusAppliedCents === 'number' && rep.bonusAppliedCents > 0 && (
                      <div className="flex justify-between gap-2 text-emerald-300">
                        <span>🎁 Bono reservado</span>
                        <strong>-{formatUsdCents(rep.bonusAppliedCents)}</strong>
                      </div>
                    )}
                  </div>

                  {!isContado && (
                    <Input
                      label="Aprobar monto parcial en USD (opcional)"
                      type="number"
                      step="0.01"
                      value={partialUsd}
                      onChange={(e) => setPartialUsd(e.target.value)}
                      placeholder={`Total: ${(rep.expectedAmountUsdCents / 100).toFixed(2)}`}
                    />
                  )}

                  <Input
                    label="Motivo obligatorio si rechazas"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Ej. Referencia no aparece en extracto"
                  />

                  {confirmAction === 'approve' ? (
                    <div className="space-y-3 rounded-[16px] border border-emerald-500/40 bg-emerald-500/10 p-3.5">
                      <p className="font-bold text-emerald-200">
                        ¿Confirmas aprobar este pago ({formatUsdCents(rep.expectedAmountUsdCents)})?
                      </p>
                      <p className="text-[11px] text-emerald-200/80">
                        {isContado
                          ? 'Se registrará el ingreso en caja, se marcará el período como pagado, se consumirá el bono (si aplica) y se acreditarán los puntos.'
                          : 'Se descontará la deuda del cliente, se registrará el ingreso y se acreditarán los puntos.'}
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="secondary" disabled={busy} onClick={() => setConfirmAction(null)}>
                          Cancelar
                        </Button>
                        <Button variant="primary" loading={busy} onClick={() => handleConfirm(rep)}>
                          Sí, aprobar
                        </Button>
                      </div>
                    </div>
                  ) : confirmAction === 'reject' ? (
                    <div className="space-y-3 rounded-[16px] border border-rose-500/40 bg-rose-500/10 p-3.5">
                      <p className="font-bold text-rose-200">¿Confirmas rechazar este reporte?</p>
                      <p className="text-[11px] text-rose-200/80">
                        Motivo: &ldquo;{rejectReason.trim()}&rdquo;. El cliente recibirá una notificación y podrá reportar de nuevo.
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="secondary" disabled={busy} onClick={() => setConfirmAction(null)}>
                          Cancelar
                        </Button>
                        <Button variant="danger" loading={busy} onClick={() => handleReject(rep)}>
                          Sí, rechazar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() => {
                          if (rejectReason.trim().length < 5) {
                            toast.warning('Escribe el motivo del rechazo (mínimo 5 caracteres)');
                            return;
                          }
                          setConfirmAction('reject');
                        }}
                        className="min-h-[52px] rounded-[16px]"
                      >
                        <XCircle className="h-4 w-4" />
                        <span>Rechazar</span>
                      </Button>
                      <Button
                        variant="primary"
                        disabled={busy}
                        onClick={() => setConfirmAction('approve')}
                        className="min-h-[52px] rounded-[16px]"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Aprobar</span>
                      </Button>
                    </div>
                  )}
                </div>
              );
            })()}
          </Modal>
        </div>
      )}

      {/* TAB 2: HISTORIAL */}
      {!loadingData && !loadError && subTab === 'historial' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(['CONFIRMED', 'PARTIAL', 'REJECTED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setHistFilter(st)}
                className={`min-h-[40px] rounded-[12px] px-3.5 text-xs font-extrabold transition ${
                  histFilter === st
                    ? 'bg-[#f97316] text-slate-950'
                    : 'border border-[#1e293b] bg-[#0f172a] text-[#94a3b8]'
                }`}
              >
                {st === 'CONFIRMED' ? 'Aprobados' : st === 'PARTIAL' ? 'Parciales' : 'Rechazados'}
              </button>
            ))}
          </div>
          {histList.length === 0 ? (
            <EmptyState title="Sin pagos en esta categoría" description="Aún no hay registros con este estado." />
          ) : (
            histList.slice(0, 25).map((r) => (
              <Card key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                <div>
                  <p className="font-extrabold text-[#f1f5f9]">
                    {r.customerName} · Ref. {r.referenceNumber} ({r.originBank})
                  </p>
                  <p className="text-[#94a3b8] tabular-nums">
                    {formatVesCents(r.reportedAmountVesCents)} · {formatUsdCents(r.confirmedUsdCents ?? r.expectedAmountUsdCents)} ·{' '}
                    {formatShortDate(r.createdAt)}
                  </p>
                  {r.rejectionReason && <p className="mt-1 text-rose-300">Motivo: {r.rejectionReason}</p>}
                </div>
                {(r.status === 'CONFIRMED' || r.status === 'PARTIAL') && (
                  <Button size="sm" variant="danger" onClick={() => setReverseTarget(r)}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reversar</span>
                  </Button>
                )}
              </Card>
            ))
          )}
        </div>
      )}

      {/* TAB 3: CONCILIACIÓN CSV */}
      {!loadingData && !loadError && subTab === 'conciliacion' && (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            <div>
              <h3 className="text-sm font-extrabold text-[#f1f5f9]">Importar extracto bancario (CSV)</h3>
              <p className="text-xs text-[#94a3b8]">
                Columnas: <code>fecha, referencia, monto_bs, descripcion</code>. Sugiere coincidencias pero{' '}
                <strong>nunca aprueba solo</strong>.
              </p>
            </div>
            <label className="press-scale inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[14px] bg-[#f97316] px-4 text-xs font-extrabold text-slate-950">
              <Upload className="h-4 w-4" />
              <span>Importar extracto CSV</span>
              <input type="file" accept=".csv,text/csv" onChange={handleCsvImport} className="hidden" />
            </label>
          </Card>

          {statementLines.length === 0 ? (
            <EmptyState
              title="Sin líneas de extracto"
              description="Importa un archivo CSV bancario para conciliar referencias."
            />
          ) : (
            <div className="space-y-3">
              {statementLines.slice(0, 30).map((line) => (
                <Card key={line.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                  <div>
                    <p className="font-bold text-[#f1f5f9]">
                      Ref. {line.reference} ·{' '}
                      <span className="text-orange-300 tabular-nums">{formatVesCents(line.amountVesCents)}</span>
                    </p>
                    <p className="text-[#94a3b8]">
                      {formatShortDate(line.date)} · {line.description}
                    </p>
                    {line.suggestedReportId && !line.linkedReportId && (
                      <p className="mt-1 text-emerald-300">Coincidencia sugerida: reporte {line.suggestedReportId}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={line.status === 'vinculado' ? 'success' : 'warning'}>{line.status}</Badge>
                    {line.suggestedReportId && line.status === 'pendiente' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={async () => {
                          await updateDoc(doc(db, 'bank_statement_lines', line.id), {
                            linkedReportId: line.suggestedReportId,
                            status: 'vinculado',
                          });
                          toast.success('Línea vinculada (revisa en Por revisar para aprobar)');
                        }}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        <span>Vincular</span>
                      </Button>
                    )}
                    {line.status === 'vinculado' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await updateDoc(doc(db, 'bank_statement_lines', line.id), {
                            linkedReportId: null,
                            status: 'pendiente',
                          });
                          toast.info('Desvinculado');
                        }}
                      >
                        <Unlink className="h-3.5 w-3.5" />
                        <span>Desvincular</span>
                      </Button>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: MÉTODOS DE PAGO (CUENTAS) */}
      {!loadingData && !loadError && subTab === 'cuentas' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[24px] font-extrabold leading-tight text-[#f1f5f9]">Métodos de pago</h2>
              <p className="text-xs text-[#94a3b8]">
                Configura las cuentas que tus clientes verán al pagar sus cuotas.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openAddWizard}
            className="press-scale flex min-h-[56px] w-full items-center justify-center gap-2 rounded-[16px] bg-[#f97316] px-5 text-base font-extrabold text-slate-950 shadow-lg shadow-orange-500/20 transition duration-200 hover:bg-orange-400"
          >
            <Plus className="h-5 w-5" />
            <span>Agregar método de pago</span>
          </button>

          {sortedBanks.length === 0 ? (
            <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#090b10] text-[#f97316]">
                <Building2 className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[#f1f5f9]">Aún no tienes métodos de pago</h3>
                <p className="mt-1 text-xs text-[#94a3b8]">
                  Agrega Pago móvil, Transferencia o Binance Pay para que tus clientes copien tus datos sin errores.
                </p>
              </div>
              <Button variant="primary" onClick={openAddWizard} className="min-h-[48px] w-full rounded-[16px]">
                <Plus className="h-4 w-4" />
                <span>Agregar método de pago</span>
              </Button>
            </Card>
          ) : (
            <div className="space-y-3">
              {sortedBanks.map((b, idx) => (
                <Card
                  key={b.id}
                  className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 transition duration-200"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <BankLogo code={b.bankCode} binance={b.accountType === 'binance'} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-extrabold text-[#f1f5f9]">{b.label || b.bankName}</p>
                        <p className="text-xs text-[#94a3b8]">{getMethodTypeLabel(b)}</p>
                        <p className="mt-0.5 truncate text-xs font-bold text-orange-300 tabular-nums">
                          {getLast4OrEmail(b)}
                        </p>
                      </div>
                    </div>
                    <Badge tone={b.active ? 'success' : 'neutral'}>{b.active ? 'Activo' : 'Inactivo'}</Badge>
                  </div>

                  {b.instructions && (
                    <p className="rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-[11px] text-[#94a3b8]">
                      Nota: {b.instructions}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2 pt-1 sm:flex sm:flex-wrap">
                    <Button size="sm" variant="secondary" onClick={() => openEditWizard(b)} className="rounded-[12px]">
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Editar</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={async () => {
                        if (!firebaseUser) return;
                        setBusy(true);
                        try {
                          await updateDoc(doc(db, 'bank_accounts', b.id), {
                            active: !b.active,
                            updatedBy: firebaseUser.uid,
                            updatedAt: new Date().toISOString(),
                          });
                          toast.info(b.active ? 'Método desactivado' : 'Método activado');
                        } catch (err) {
                          toast.error('No se pudo actualizar', err instanceof Error ? err.message : '');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="rounded-[12px]"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>{b.active ? 'Desactivar' : 'Activar'}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setPreviewAccount(b)}
                      className="rounded-[12px]"
                    >
                      <Eye className="h-3.5 w-3.5 text-orange-400" />
                      <span>Ver como cliente</span>
                    </Button>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Subir orden"
                        disabled={idx === 0 || busy}
                        onClick={() => handleMoveOrder(idx, -1)}
                        className="flex-1 rounded-[12px] border border-[#1e293b]"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Bajar orden"
                        disabled={idx === sortedBanks.length - 1 || busy}
                        onClick={() => handleMoveOrder(idx, 1)}
                        className="flex-1 rounded-[12px] border border-[#1e293b]"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3-STEP BOTTOM SHEET WIZARD: ADD / EDIT PAYMENT METHOD */}
      <BottomSheet
        open={wizardOpen}
        onClose={() => {
          setWizardOpen(false);
          resetWizard();
        }}
        title=""
      >
        <div className="space-y-4 pb-2">
          {/* Binance-style Header: Back Arrow | Title 24px | Help "?" */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-label="Atrás"
              onClick={() => {
                if (wizardStep === 0) {
                  setWizardOpen(false);
                  resetWizard();
                } else {
                  setWizardStep((s) => (s > 0 ? ((s - 1) as 0 | 1 | 2) : 0));
                }
              }}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] bg-[#090b10] text-[#f1f5f9] hover:border-[#f97316]"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="text-center">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#94a3b8]">
                Paso {wizardStep + 1} de 3
              </p>
              <h3 className="text-[24px] font-extrabold leading-tight text-[#f1f5f9]">{wizardTitle}</h3>
            </div>
            <button
              type="button"
              aria-label="Ayuda"
              onClick={() => setWizardHelpOpen((v) => !v)}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] bg-[#090b10] text-[#94a3b8] hover:text-[#f1f5f9]"
            >
              <HelpCircle className="h-5 w-5" />
            </button>
          </div>

          {wizardHelpOpen && (
            <div className="rounded-[16px] border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200">
              {wizardStep === 0 && 'Elige el tipo de cuenta receptora. Puedes crear varios métodos y ordenarlos.'}
              {wizardStep === 1 &&
                'En Transferencia, al pegar los 20 dígitos detectamos el banco automáticamente por los 4 primeros números.'}
              {wizardStep === 2 &&
                'Revisa los datos tal como los verá tu cliente con botones de copia rápida antes de guardar.'}
            </div>
          )}

          {/* STEP 1: TYPE SELECTION (3 LARGE CARDS) */}
          {wizardStep === 0 && (
            <div className="space-y-3 transition-all duration-200">
              {(
                [
                  {
                    id: 'pago_movil' as const,
                    title: 'Pago móvil',
                    desc: 'Bolívares (Bs) · Banco, teléfono, cédula/RIF y titular',
                    icon: Smartphone,
                  },
                  {
                    id: 'transferencia' as const,
                    title: 'Transferencia',
                    desc: 'Bolívares (Bs) · Cuenta de 20 dígitos, corriente o ahorro',
                    icon: Building2,
                  },
                  {
                    id: 'binance' as const,
                    title: 'Binance Pay',
                    desc: 'Dólares (USD) · Solo correo y titular',
                    icon: Wallet,
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const selected = methodKind === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setMethodKind(opt.id);
                      setFieldErrors({});
                      setWizardStep(1);
                    }}
                    className={`flex w-full items-center gap-4 rounded-[16px] border p-4 text-left transition duration-200 ${
                      selected
                        ? 'border-[#f97316] bg-orange-500/10'
                        : 'border-[#1e293b] bg-[#090b10] hover:border-[#334155]'
                    }`}
                  >
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#0f172a] text-[#f97316]">
                      <Icon className="h-6 w-6" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-base font-extrabold text-[#f1f5f9]">{opt.title}</p>
                      <p className="mt-0.5 text-xs text-[#94a3b8]">{opt.desc}</p>
                    </div>
                    <ArrowRight className="h-5 w-5 text-[#94a3b8]" />
                  </button>
                );
              })}
            </div>
          )}

          {/* STEP 2: FIELDS WITH PER-FIELD VALIDATION */}
          {wizardStep === 1 && (
            <div className="space-y-3 transition-all duration-200">
              <div>
                <Input
                  label="Nombre del método *"
                  placeholder={
                    methodKind === 'binance'
                      ? 'Ej. Binance Pay Alba Fitness'
                      : 'Ej. Banco Venezuela sede Chivacoa'
                  }
                  maxLength={80}
                  value={label}
                  onChange={(e) => {
                    setLabel(e.target.value);
                    setFieldErrors((f) => ({ ...f, label: '' }));
                  }}
                />
                {fieldErrors.label && <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.label}</p>}
              </div>

              {methodKind === 'pago_movil' && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#94a3b8]">Banco *</label>
                    <select
                      aria-label="Banco"
                      value={bankCode}
                      onChange={(e) => {
                        setBankCode(e.target.value);
                        setFieldErrors((f) => ({ ...f, bankCode: '' }));
                      }}
                      className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-[#f1f5f9]"
                    >
                      <option value="">Selecciona el banco</option>
                      {Object.entries(VE_BANKS).map(([c, n]) => (
                        <option key={c} value={c}>
                          {c} · {n}
                        </option>
                      ))}
                    </select>
                    {fieldErrors.bankCode && (
                      <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.bankCode}</p>
                    )}
                  </div>
                  <div>
                    <Input
                      label="Teléfono Pago Móvil *"
                      inputMode="tel"
                      placeholder="Ej. 04121234567"
                      value={accNum}
                      onChange={(e) => {
                        setAccNum(e.target.value);
                        setFieldErrors((f) => ({ ...f, accNum: '' }));
                      }}
                    />
                    {fieldErrors.accNum && (
                      <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.accNum}</p>
                    )}
                  </div>
                </>
              )}

              {methodKind === 'transferencia' && (
                <>
                  <div>
                    <Input
                      label="Cuenta de 20 dígitos *"
                      inputMode="numeric"
                      placeholder="01020000000000000000"
                      maxLength={24}
                      value={accNum}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAccNum(val);
                        const detected = detectBankCode(val);
                        if (detected) setBankCode(detected);
                        setFieldErrors((f) => ({ ...f, accNum: '', bankCode: '' }));
                      }}
                    />
                    {detectedCode && VE_BANKS[detectedCode] && (
                      <div className="mt-2 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                        <BankLogo code={detectedCode} />
                        <span>
                          Banco detectado: <strong>{detectedCode} · {VE_BANKS[detectedCode]}</strong>
                        </span>
                      </div>
                    )}
                    {fieldErrors.accNum && (
                      <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.accNum}</p>
                    )}
                    {fieldErrors.bankCode && (
                      <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.bankCode}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#94a3b8]">Tipo de cuenta *</label>
                    <div className="grid grid-cols-2 gap-2">
                      {(['corriente', 'ahorro'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setTransferSubType(t)}
                          className={`min-h-[44px] rounded-[12px] border text-xs font-extrabold capitalize transition ${
                            transferSubType === t
                              ? 'border-[#f97316] bg-orange-500/15 text-orange-300'
                              : 'border-[#1e293b] bg-[#090b10] text-[#94a3b8]'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {methodKind === 'binance' && (
                <div>
                  <Input
                    label="Correo de Binance Pay *"
                    type="email"
                    placeholder="pagos@albafitness.com"
                    value={accNum}
                    onChange={(e) => {
                      setAccNum(e.target.value);
                      setFieldErrors((f) => ({ ...f, accNum: '' }));
                    }}
                  />
                  {fieldErrors.accNum && (
                    <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.accNum}</p>
                  )}
                </div>
              )}

              {methodKind !== 'binance' && (
                <div>
                  <Input
                    label="Cédula / RIF *"
                    placeholder="Ej. V-20123456 o J-401234567"
                    value={taxId}
                    onChange={(e) => {
                      setTaxId(e.target.value);
                      setFieldErrors((f) => ({ ...f, taxId: '' }));
                    }}
                  />
                  {fieldErrors.taxId && <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.taxId}</p>}
                </div>
              )}

              <div>
                <Input
                  label="Titular *"
                  placeholder="Nombre completo o razón social"
                  value={holder}
                  onChange={(e) => {
                    setHolder(e.target.value);
                    setFieldErrors((f) => ({ ...f, holder: '' }));
                  }}
                />
                {fieldErrors.holder && <p className="mt-1 text-xs font-semibold text-rose-400">{fieldErrors.holder}</p>}
              </div>

              <Input
                label="Nota opcional para el cliente"
                placeholder="Ej. Enviar capture solo si es transferencia de otro banco"
                maxLength={140}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />

              <button
                type="button"
                onClick={() => {
                  if (validateStep2()) setWizardStep(2);
                }}
                className="press-scale mt-2 flex min-h-[56px] w-full items-center justify-center rounded-[16px] bg-[#f97316] text-base font-extrabold text-slate-950"
              >
                Continuar a vista previa
              </button>
            </div>
          )}

          {/* STEP 3: EXACT CLIENT PREVIEW + GUARDAR */}
          {wizardStep === 2 && (
            <div className="space-y-4 transition-all duration-200">
              <p className="text-xs text-[#94a3b8]">
                Así verá este método tu cliente en la pantalla <strong>Realiza tu pago</strong>:
              </p>

              <div className="space-y-3 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4">
                <div className="flex items-center gap-3">
                  <BankLogo code={methodKind === 'binance' ? '' : detectedCode} binance={methodKind === 'binance'} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-extrabold text-[#f1f5f9]">{label.trim()}</p>
                    <p className="text-xs text-[#94a3b8]">
                      {getMethodTypeLabel({ accountType: resolvedAccountType })}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-center gap-2 rounded-[12px] border border-[#f97316]/40 bg-orange-500/10 py-2.5 text-xs font-extrabold text-[#f97316]">
                  <Copy className="h-4 w-4" />
                  <span>Copiar todo</span>
                </div>

                <div className="space-y-2.5">
                  {buildClientPreviewRows({
                    accountType: resolvedAccountType,
                    bankCode: methodKind === 'binance' ? '' : detectedCode,
                    bankName: resolvedBankName,
                    accountHolder: holder.trim(),
                    taxOrPersonalId: methodKind === 'binance' ? 'N/A' : taxId.trim(),
                    accountNumberOrPhone: methodKind === 'binance' ? accNum.trim() : accNum.replace(/\D/g, ''),
                  }).map(([k, v]) => (
                    <div
                      key={k}
                      className="flex items-center justify-between gap-2 rounded-[14px] border border-[#1e293b] bg-[#0f172a] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="text-[11px] text-[#94a3b8]">{k}</p>
                        <p className="break-all text-sm font-bold text-[#f1f5f9]">{v}</p>
                      </div>
                      <Copy className="h-4 w-4 shrink-0 text-[#94a3b8]" />
                    </div>
                  ))}
                </div>

                {note.trim() && (
                  <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    {note.trim()}
                  </p>
                )}
              </div>

              <Button
                type="button"
                variant="primary"
                loading={busy}
                onClick={handleSaveMethod}
                className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
              >
                Guardar
              </Button>
            </div>
          )}
        </div>
      </BottomSheet>

      {/* "VER COMO CLIENTE" MODAL FOR EXISTING METHOD */}
      <Modal
        open={previewAccount !== null}
        onClose={() => setPreviewAccount(null)}
        title="Vista como cliente"
      >
        {previewAccount && (
          <div className="space-y-3">
            <div className="flex items-center gap-3 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-3.5">
              <BankLogo code={previewAccount.bankCode} binance={previewAccount.accountType === 'binance'} />
              <div className="min-w-0">
                <p className="truncate text-sm font-extrabold text-[#f1f5f9]">
                  {previewAccount.label || previewAccount.bankName}
                </p>
                <p className="text-xs text-[#94a3b8]">{getMethodTypeLabel(previewAccount)}</p>
              </div>
            </div>

            <div className="space-y-2.5">
              {buildClientPreviewRows({
                accountType:
                  (previewAccount.accountType as 'pago_movil' | 'corriente' | 'ahorro' | 'binance') || 'pago_movil',
                bankCode: previewAccount.bankCode,
                bankName: previewAccount.bankName,
                accountHolder: previewAccount.accountHolder,
                taxOrPersonalId: previewAccount.taxOrPersonalId,
                accountNumberOrPhone: previewAccount.accountNumberOrPhone,
              }).map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-center justify-between gap-2 rounded-[14px] border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] text-[#94a3b8]">{k}</p>
                    <p className="break-all text-sm font-bold text-[#f1f5f9]">{v}</p>
                  </div>
                  <Copy className="h-4 w-4 shrink-0 text-[#94a3b8]" />
                </div>
              ))}
            </div>

            {previewAccount.instructions && (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                {previewAccount.instructions}
              </p>
            )}

            <Button
              variant="secondary"
              onClick={() => setPreviewAccount(null)}
              className="min-h-[48px] w-full rounded-[16px]"
            >
              Cerrar vista previa
            </Button>
          </div>
        )}
      </Modal>

      {/* REVERSAL MODAL */}
      <Modal open={reverseTarget !== null} onClose={() => setReverseTarget(null)} title="Reversar pago aprobado">
        <div className="space-y-4">
          <p className="text-xs text-[#94a3b8]">
            Crea un asiento compensatorio en el ledger y restaura el saldo de la cuota sin borrar ningún registro.
          </p>
          <Input
            label="Motivo obligatorio (mínimo 6 caracteres)"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="Ej. Transferencia reversada por el banco"
          />
          <Button variant="danger" loading={busy} onClick={handleReverse} className="w-full">
            Confirmar reverso contable
          </Button>
        </div>
      </Modal>
    </div>
  );
};
