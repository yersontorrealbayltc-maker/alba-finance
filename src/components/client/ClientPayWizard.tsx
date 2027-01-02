import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  HelpCircle,
  Home,
  RefreshCw,
  Store,
  Upload,
} from 'lucide-react';
import type { BankAccountConfig, CreditInstallment, ServiceModality } from '../../../shared/albaCredit/types';
import { SERVICE_CASH_PRICES_CENTS } from '../../../shared/albaCredit/types';
import { VE_BANKS } from '../../../shared/albaCredit/bankCatalog';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { albaCreditApi, type AvailableOfferDto } from '../../services/albaCreditClient';
import { addDaysIso, compressImageToDataUrl, computePeriodKey, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { Badge, Button, Card, Input, MoneyInput } from '../ui/Primitives';
import { Modal } from '../ui/Overlays';
import { BankLogo } from '../ui/BankLogo';
import { useToast } from '../ui/ToastProvider';
import { useOnlineStatus } from '../OfflineBanner';

interface Props {
  mode?: 'cuotas' | 'contado' | 'inicial';
  pendingDownPayment?: {
    creditRequestId: string;
    downPaymentCents: number;
    downPaymentPercent: number;
    serviceModality: ServiceModality;
    servicePeriodKey: string;
  } | null;
  unpaidInstallments: CreditInstallment[];
  initialSelectedIds: string[];
  initialContadoService?: ServiceModality;
  initialContadoPeriod?: string;
  bankAccounts: BankAccountConfig[];
  bcvQuote: {
    available: boolean;
    rate: number | null;
    effectiveDate: string | null;
    verificationStatus: string;
    warning?: string;
  } | null;
  availableBonusCents?: number;
  maxBonusCoveragePct?: number;
  legacyFiadoDebtUsd: number;
  onRetryBcv?: () => Promise<void> | void;
  onSuccess: () => void;
  onGoHome?: () => void;
  onCancelContado?: () => void;
}

const CONTADO_SERVICE_OPTIONS: { id: ServiceModality; label: string; desc: string }[] = [
  { id: 'mensualidad', label: 'Mensualidad', desc: 'Acceso completo durante el mes elegido' },
  { id: 'semana', label: 'Semana', desc: 'Acceso completo durante la semana elegida' },
  { id: 'sesion', label: 'Sesión', desc: 'Entrada individual de entrenamiento' },
];

function getServiceDisplayLabel(mod: ServiceModality): string {
  if (mod === 'mensualidad') return 'Mensualidad';
  if (mod === 'semana') return 'Semana';
  return 'Sesión';
}

function formatPointsLabel(usdCents: number): string {
  const pts = Math.round((usdCents / 100) * 0.5 * 100) / 100;
  return `+${pts} pts`;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const STORAGE_KEY_CUOTAS = 'alba_pay_wizard_v2';
const STORAGE_KEY_CONTADO = 'alba_pay_contado_v1';
const LAST_BANK_KEY = 'alba_last_bank_account_id';

type WizardStep = 0 | 1 | 2 | 3 | 4 | 5;

interface PersistedPayState {
  step: WizardStep;
  selectedIds: string[];
  contadoService?: ServiceModality;
  contadoPeriod?: string;
  useBonus: boolean;
  payChannel: 'bs' | 'binance';
  selectedBankId: string;
  originBank: string;
  referenceNumber: string;
  paymentDate: string;
  reportedAmount: string;
}

function getMethodTypeLabel(b: Pick<BankAccountConfig, 'accountType'>): string {
  if (b.accountType === 'binance') return 'Binance Pay (USD)';
  if (b.accountType === 'pago_movil') return 'Pago móvil (Bs)';
  if (b.accountType === 'ahorro') return 'Transferencia · Ahorro';
  return 'Transferencia · Corriente';
}

function sanitizeCopyValue(value: string, kind: 'numeric' | 'id' | 'text'): string {
  if (kind === 'numeric') return value.replace(/[\s.-]/g, '');
  if (kind === 'id') return value.replace(/[\s.]/g, '');
  return value.trim();
}

export const ClientPayWizard: React.FC<Props> = ({
  mode = 'cuotas',
  pendingDownPayment = null,
  unpaidInstallments,
  initialSelectedIds,
  initialContadoService,
  initialContadoPeriod,
  bankAccounts,
  bcvQuote,
  availableBonusCents = 0,
  maxBonusCoveragePct = 50,
  legacyFiadoDebtUsd,
  onRetryBcv,
  onSuccess,
  onGoHome,
  onCancelContado,
}) => {
  const isContado = mode === 'contado';
  const isInicial = mode === 'inicial' && Boolean(pendingDownPayment);
  const storageKey = isInicial
    ? `alba_pay_inicial_${pendingDownPayment?.creditRequestId || 'v1'}`
    : isContado
      ? STORAGE_KEY_CONTADO
      : STORAGE_KEY_CUOTAS;
  const toast = useToast();
  const online = useOnlineStatus();
  const today = todayIsoDate();
  const submitGuardRef = useRef(false);

  // Sort active bank accounts by order
  const sortedBanks = useMemo(() => {
    return [...bankAccounts].sort((a, b) => {
      const oa = typeof a.order === 'number' ? a.order : 9999;
      const ob = typeof b.order === 'number' ? b.order : 9999;
      if (oa !== ob) return oa - ob;
      return (a.label || a.bankName).localeCompare(b.label || b.bankName);
    });
  }, [bankAccounts]);

  // Sort overdue installments first
  const sortedInstallments = useMemo(() => {
    return [...unpaidInstallments].sort((a, b) => {
      const aOver = a.dueDate < today ? 0 : 1;
      const bOver = b.dueDate < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      return a.dueDate.localeCompare(b.dueDate);
    });
  }, [unpaidInstallments, today]);

  // Restore saved state so leaving to banking app and returning keeps step & method
  const restored = useMemo<Partial<PersistedPayState>>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Partial<PersistedPayState>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }, [storageKey]);

  const [step, setStep] = useState<WizardStep>(() => {
    if (isInicial) {
      if (typeof restored.step === 'number' && restored.step >= 2 && restored.step <= 4) {
        return restored.step as WizardStep;
      }
      return 2;
    }
    if (typeof restored.step === 'number' && restored.step >= 0 && restored.step <= 4) {
      if (!isContado && restored.step === 1) return 2;
      return restored.step as WizardStep;
    }
    return 0;
  });

  const [contadoService, setContadoService] = useState<ServiceModality>(() => {
    if (initialContadoService) return initialContadoService;
    if (restored.contadoService) return restored.contadoService;
    return 'mensualidad';
  });

  const [contadoPeriod, setContadoPeriod] = useState<string>(() => {
    if (initialContadoPeriod) return initialContadoPeriod;
    if (restored.contadoPeriod) return restored.contadoPeriod;
    return computePeriodKey(initialContadoService || restored.contadoService || 'mensualidad');
  });

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (initialSelectedIds.length > 0) return initialSelectedIds;
    if (Array.isArray(restored.selectedIds) && restored.selectedIds.length > 0) {
      const valid = restored.selectedIds.filter((id) => sortedInstallments.some((i) => i.id === id));
      if (valid.length > 0) return valid;
    }
    return sortedInstallments[0] ? [sortedInstallments[0].id] : [];
  });

  const [useBonus, setUseBonus] = useState<boolean>(() => Boolean(restored.useBonus));
  const [payChannel, setPayChannel] = useState<'bs' | 'binance'>(() =>
    restored.payChannel === 'binance' ? 'binance' : 'bs'
  );
  const [lastUsedBankId, setLastUsedBankId] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_BANK_KEY) || '';
    } catch {
      return '';
    }
  });
  const [selectedBankId, setSelectedBankId] = useState<string>(() => {
    if (restored.selectedBankId && sortedBanks.some((b) => b.id === restored.selectedBankId)) {
      return restored.selectedBankId;
    }
    try {
      const saved = localStorage.getItem(LAST_BANK_KEY);
      if (saved && sortedBanks.some((b) => b.id === saved)) return saved;
    } catch {
      // ignore
    }
    return sortedBanks[0]?.id || '';
  });

  const [originBank, setOriginBank] = useState<string>(() => restored.originBank || '');
  const [paymentDate, setPaymentDate] = useState<string>(() => restored.paymentDate || today);
  const [reportedAmount, setReportedAmount] = useState<string>(() => restored.reportedAmount || '');
  const [referenceNumber, setReferenceNumber] = useState<string>(() => restored.referenceNumber || '');
  const [receiptImage, setReceiptImage] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [gymPayOpen, setGymPayOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [doneResult, setDoneResult] = useState<{
    ref: string;
    count: number;
    serviceLabel?: string;
    periodKey?: string;
    usdCents: number;
    vesCents: number;
    methodName: string;
    isBinance: boolean;
  } | null>(null);

  // If parent sends new initialSelectedIds (e.g. clicking "Reportar de nuevo" or "Pagar cuota")
  useEffect(() => {
    if (initialSelectedIds.length > 0) {
      setSelectedIds(initialSelectedIds);
    }
  }, [initialSelectedIds]);

  useEffect(() => {
    if (initialContadoService) {
      setContadoService(initialContadoService);
      setContadoPeriod(initialContadoPeriod || computePeriodKey(initialContadoService));
    }
  }, [initialContadoService, initialContadoPeriod]);

  const [availableOffers, setAvailableOffers] = useState<AvailableOfferDto[]>([]);
  const [selectedOffer, setSelectedOffer] = useState<AvailableOfferDto | null>(null);

  useEffect(() => {
    if (!isContado) return;
    let cancelled = false;
    albaCreditApi
      .getAvailableOffers()
      .then((res) => {
        if (!cancelled) setAvailableOffers(res.items || []);
      })
      .catch(() => {
        if (!cancelled) setAvailableOffers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isContado]);

  const handleSelectContadoService = (mod: ServiceModality) => {
    setSelectedOffer(null);
    setContadoService(mod);
    setContadoPeriod(computePeriodKey(mod));
  };

  const handleSelectOffer = (offer: AvailableOfferDto) => {
    setSelectedOffer(offer);
    setContadoService(offer.serviceModality);
    setContadoPeriod(computePeriodKey(offer.serviceModality));
    setUseBonus(false);
  };

  const selectedList = sortedInstallments.filter((i) => selectedIds.includes(i.id));
  const rawTotalUsdCents = isInicial
    ? Math.round(Number(pendingDownPayment?.downPaymentCents || 0))
    : isContado
      ? selectedOffer
        ? selectedOffer.specialPriceUsdCents
        : SERVICE_CASH_PRICES_CENTS[contadoService]
      : selectedList.reduce((s, i) => s + i.remainingUsdCents, 0);
  const maxBonusCents =
    isInicial || Boolean(selectedOffer)
      ? 0
      : Math.min(availableBonusCents, Math.floor((rawTotalUsdCents * maxBonusCoveragePct) / 100));
  const appliedBonusCents = isInicial || Boolean(selectedOffer) ? 0 : useBonus ? maxBonusCents : 0;
  const totalUsdCents = Math.max(0, rawTotalUsdCents - appliedBonusCents);
  const totalVesCents =
    bcvQuote?.available && bcvQuote.rate ? convertUsdCentsToVesCents(totalUsdCents, bcvQuote.rate) : null;

  const filteredBanks = useMemo(
    () => sortedBanks.filter((b) => (payChannel === 'binance' ? b.accountType === 'binance' : b.accountType !== 'binance')),
    [sortedBanks, payChannel]
  );

  const activeBank =
    filteredBanks.find((b) => b.id === selectedBankId) || filteredBanks[0] || null;
  const isBinance = activeBank?.accountType === 'binance';

  // Persist wizard state across app switches (steps 0..4)
  useEffect(() => {
    if (step === 5 || doneResult) return;
    try {
      const payload: PersistedPayState = {
        step,
        selectedIds,
        contadoService,
        contadoPeriod,
        useBonus,
        payChannel,
        selectedBankId: activeBank?.id || selectedBankId,
        originBank,
        referenceNumber,
        paymentDate,
        reportedAmount,
      };
      sessionStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [
    storageKey,
    step,
    doneResult,
    selectedIds,
    contadoService,
    contadoPeriod,
    useBonus,
    payChannel,
    activeBank?.id,
    selectedBankId,
    originBank,
    referenceNumber,
    paymentDate,
    reportedAmount,
  ]);

  // Pre-fill reported amount when entering Reference Step (step 4)
  const enterReferenceStep = () => {
    if (isBinance) {
      setOriginBank('Binance Pay');
      setReportedAmount((totalUsdCents / 100).toFixed(2));
    } else {
      if (originBank === 'Binance Pay') setOriginBank('');
      if (totalVesCents !== null) {
        setReportedAmount((totalVesCents / 100).toFixed(2));
      }
    }
    setSubmitError(null);
    setStep(4);
  };

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const copyTextWithFeedback = async (key: string, textToCopy: string) => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedKey(key);
      toast.success('Copiado');
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      toast.info('Mantén presionado el texto para copiarlo manualmente');
    }
  };

  const handleCopyAll = async () => {
    if (!activeBank) return;
    let block = '';
    if (isBinance) {
      block = [
        `Método: Binance Pay`,
        `Correo: ${activeBank.accountNumberOrPhone.trim()}`,
        `Titular: ${activeBank.accountHolder.trim()}`,
        `Monto: $${(totalUsdCents / 100).toFixed(2)} USD`,
      ].join('\n');
    } else {
      const bankLine = activeBank.bankCode
        ? `${activeBank.bankCode} - ${activeBank.bankName}`
        : activeBank.bankName;
      const numberLabel = activeBank.accountType === 'pago_movil' ? 'Teléfono' : 'Cuenta';
      const cleanNumber = sanitizeCopyValue(activeBank.accountNumberOrPhone, 'numeric');
      const cleanTaxId = sanitizeCopyValue(activeBank.taxOrPersonalId, 'id');
      const amountBs = totalVesCents !== null ? (totalVesCents / 100).toFixed(2) : '0.00';
      block = [
        `Banco: ${bankLine}`,
        `${numberLabel}: ${cleanNumber}`,
        `Cédula/RIF: ${cleanTaxId}`,
        `Titular: ${activeBank.accountHolder.trim()}`,
        `Monto: Bs ${amountBs}`,
      ].join('\n');
    }
    await copyTextWithFeedback('copy_all', block);
  };

  const handlePasteReference = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.trim()) {
        setReferenceNumber(clip.trim());
        toast.success('Referencia pegada');
      } else {
        toast.info('El portapapeles está vacío');
      }
    } catch {
      toast.info('Pega manualmente en el campo de referencia');
    }
  };

  const handleReceiptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file, 720, 0.72);
      setReceiptImage(dataUrl);
      toast.success('Comprobante cargado');
    } catch {
      toast.error('No se pudo procesar la imagen');
    }
  };

  const [retryingBcv, setRetryingBcv] = useState(false);

  const handleRetryBcvClick = async () => {
    if (!onRetryBcv || retryingBcv) return;
    setRetryingBcv(true);
    try {
      await onRetryBcv();
    } finally {
      setRetryingBcv(false);
    }
  };

  const normalizedAmountStr = String(reportedAmount || '').replace(',', '.').trim();
  const numericAmount = Number(normalizedAmountStr);
  const referenceDigitsCount = referenceNumber.replace(/\D/g, '').length;
  const hasValidReference = isBinance ? referenceNumber.trim().length >= 4 : referenceDigitsCount >= 4;
  const hasValidOriginBank = isBinance || originBank.trim().length >= 2;
  const hasValidAmount = normalizedAmountStr.length > 0 && Number.isFinite(numericAmount) && numericAmount > 0;
  const hasValidDate = isValidIsoDate(paymentDate.trim());
  const hasValidBcv = Boolean(bcvQuote?.available && typeof bcvQuote.rate === 'number' && bcvQuote.rate > 0);

  const missingFields: string[] = [];
  if (!activeBank) missingFields.push('método de pago');
  if (!isContado && !isInicial && selectedList.length === 0) missingFields.push('cuota a pagar');
  if (isContado && !contadoPeriod.trim()) missingFields.push('período');
  if (!hasValidReference) {
    missingFields.push(isBinance ? 'ID de la orden (mín. 4 caracteres)' : 'referencia (mín. 4 dígitos)');
  }
  if (!hasValidOriginBank) missingFields.push('banco de origen');
  if (!hasValidAmount) missingFields.push('monto mayor que 0');
  if (!hasValidDate) missingFields.push('fecha válida');

  const isStep4Valid = missingFields.length === 0;
  const submitBlockedReason = !online
    ? 'Sin conexión a internet.'
    : missingFields.length > 0
      ? `Falta: ${missingFields.join(', ')}`
      : !hasValidBcv
        ? 'Falta: tasa oficial BCV vigente (toca Reintentar arriba)'
        : null;

  const handleSubmit = async () => {
    if (submitGuardRef.current || submitting) return;
    if (!online) {
      setSubmitError('Sin conexión a internet. Conéctate e intenta de nuevo.');
      return;
    }
    if (!activeBank || (!isContado && !isInicial && selectedList.length === 0) || !isStep4Valid) return;

    // Convert USD input to VES cents using BCV rate if Binance Pay, otherwise use VES directly
    let reportedVesCents = Math.round(numericAmount * 100);
    if (isBinance) {
      if (hasValidBcv && bcvQuote?.rate) {
        reportedVesCents = convertUsdCentsToVesCents(Math.round(numericAmount * 100), bcvQuote.rate);
      } else {
        setSubmitError(
          bcvQuote?.warning || 'No hay una tasa oficial BCV vigente disponible. Toca Reintentar o avisa al gimnasio.'
        );
        return;
      }
    }

    submitGuardRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const finalOrigin = isBinance ? 'Binance Pay' : originBank.trim();
      if (isInicial && pendingDownPayment) {
        const idemKey = `INIT_${pendingDownPayment.creditRequestId}_${referenceNumber.trim()}`;
        await albaCreditApi.reportDownPayment({
          creditRequestId: pendingDownPayment.creditRequestId,
          bankAccountId: activeBank.id,
          originBank: finalOrigin,
          referenceNumber: referenceNumber.trim(),
          reportedAmountVesCents: reportedVesCents,
          paymentDate,
          receiptImageDataUrl: receiptImage,
          idempotencyKey: idemKey,
        });
      } else if (isContado) {
        const periodKey = contadoPeriod.trim() || computePeriodKey(contadoService);
        const idemKey = `CASH_${contadoService}_${periodKey}_${referenceNumber.trim()}`;
        await albaCreditApi.submitCashPaymentReport({
          serviceModality: contadoService,
          servicePeriodKey: periodKey,
          bankAccountId: activeBank.id,
          originBank: finalOrigin,
          referenceNumber: referenceNumber.trim(),
          reportedAmountVesCents: reportedVesCents,
          bonusAppliedCents: selectedOffer ? 0 : appliedBonusCents,
          paymentDate,
          receiptImageDataUrl: receiptImage,
          idempotencyKey: idemKey,
          ...(selectedOffer ? { offerId: selectedOffer.id } : {}),
        });
      } else {
        const idemKey = `${selectedList.map((i) => i.id).join('_').slice(0, 24)}_${referenceNumber.trim()}_${Date.now()}`;
        if (selectedList.length === 1) {
          await albaCreditApi.submitPaymentReport({
            installmentId: selectedList[0].id,
            bankAccountId: activeBank.id,
            originBank: finalOrigin,
            referenceNumber: referenceNumber.trim(),
            reportedAmountVesCents: reportedVesCents,
            bonusAppliedCents: appliedBonusCents,
            paymentDate,
            receiptImageDataUrl: receiptImage,
            idempotencyKey: idemKey,
          });
        } else {
          await albaCreditApi.submitBatchPaymentReport({
            installmentIds: selectedList.map((i) => i.id),
            bankAccountId: activeBank.id,
            originBank: finalOrigin,
            referenceNumber: referenceNumber.trim(),
            reportedAmountVesCents: reportedVesCents,
            bonusAppliedCents: appliedBonusCents,
            paymentDate,
            receiptImageDataUrl: receiptImage,
            idempotencyKey: idemKey,
          });
        }
      }

      try {
        localStorage.setItem(LAST_BANK_KEY, activeBank.id);
        setLastUsedBankId(activeBank.id);
        sessionStorage.removeItem(storageKey);
      } catch {
        // ignore
      }

      setDoneResult({
        ref: referenceNumber.trim(),
        count: isContado || isInicial ? 1 : selectedList.length,
        serviceLabel: isInicial && pendingDownPayment
          ? `Inicial (${pendingDownPayment.downPaymentPercent}%) · ${getServiceDisplayLabel(pendingDownPayment.serviceModality)}`
          : isContado
            ? selectedOffer
              ? `${selectedOffer.name} (${getServiceDisplayLabel(contadoService)})`
              : getServiceDisplayLabel(contadoService)
            : undefined,
        periodKey: isInicial && pendingDownPayment
          ? pendingDownPayment.servicePeriodKey
          : isContado
            ? (contadoPeriod.trim() || computePeriodKey(contadoService))
            : undefined,
        usdCents: totalUsdCents,
        vesCents: reportedVesCents,
        methodName: activeBank.label || activeBank.bankName,
        isBinance,
      });
      setStep(5);
      toast.success(
        isInicial ? 'Inicial enviada para revisión' : 'Pago enviado',
        isInicial ? 'El reloj de 24h quedó detenido mientras validamos tu pago.' : 'Tu reporte quedó En revisión.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error de red al enviar el pago';
      setSubmitError(msg);
      toast.error('No se pudo enviar el pago', msg);
    } finally {
      setSubmitting(false);
      submitGuardRef.current = false;
    }
  };

  const screenMeta = (
    isContado
      ? [
          { title: '¿Qué vas a pagar?', help: 'Elige Mensualidad, Semana o Sesión. Este pago es de contado (sin recargo ni deuda).' },
          { title: 'Resumen de tu pago', help: 'Verifica el servicio, período y si deseas descontar parte del monto con tu bono de regalo.' },
          { title: 'Selecciona un método de pago', help: 'Elige si pagarás en Bolívares (Bs) o Binance Pay y toca la cuenta que prefieras.' },
          { title: 'Realiza tu pago', help: 'Copia los datos exactos, haz el pago en tu banco y al volver toca "Ya pagué".' },
          { title: 'Registra tu transacción', help: 'Escribe la referencia o ID de la orden. El comprobante es opcional.' },
          { title: 'Pago en revisión', help: 'Al aprobarse se registrará tu período pagado y se sumarán tus puntos automáticamente.' },
        ]
      : [
          { title: '¿Qué deseas pagar?', help: 'Marca una o varias cuotas pendientes. Si tienes bono disponible, puedes aplicarlo aquí.' },
          { title: 'Resumen', help: 'Verifica el total a pagar.' },
          { title: 'Selecciona un método de pago', help: 'Elige si pagarás en Bolívares (Bs) o Binance Pay y toca la cuenta que prefieras.' },
          { title: 'Realiza tu pago', help: 'Copia los datos exactos, haz el pago en tu banco y al volver toca "Ya pagué".' },
          { title: 'Confirma tu pago', help: 'Escribe la referencia o ID de la orden. El comprobante es opcional.' },
          { title: 'Pago en revisión', help: 'El administrador verificará tu referencia para bajar tu deuda y sumar tus puntos.' },
        ]
  )[step];

  // Done Screen (step 5)
  if (step === 5 && doneResult) {
    return (
      <div className="space-y-4 pb-8 transition-all duration-300">
        <Card className="space-y-5 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-6 text-center">
          <div className="mx-auto flex h-16 w-16 animate-bounce items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
            <CheckCircle2 className="h-9 w-9" />
          </div>
          <div className="space-y-1">
            <Badge tone="warning">En revisión</Badge>
            <h2 className="pt-1 text-[24px] font-extrabold leading-tight text-[#f1f5f9]">Pago en revisión</h2>
            <p className="text-xs text-[#94a3b8]">
              {isContado
                ? 'Apenas el administrador confirme tu pago, tu período quedará activo y se sumarán tus puntos.'
                : 'Tu deuda bajará y tus puntos se sumarán apenas el administrador confirme el pago.'}
            </p>
          </div>

          <div className="space-y-2 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4 text-left text-xs tabular-nums">
            {isContado && doneResult.serviceLabel && (
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Servicio</span>
                <strong className="text-[#f1f5f9]">
                  {doneResult.serviceLabel} · {doneResult.periodKey}
                </strong>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-[#94a3b8]">Método</span>
              <strong className="text-[#f1f5f9]">{doneResult.methodName}</strong>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#94a3b8]">{doneResult.isBinance ? 'ID de orden' : 'Referencia'}</span>
              <strong className="text-[#f97316]">{doneResult.ref}</strong>
            </div>
            {!isContado && (
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Cuotas</span>
                <strong className="text-[#f1f5f9]">{doneResult.count}</strong>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-[#94a3b8]">Monto</span>
              <strong className="text-[#f1f5f9]">
                {doneResult.isBinance
                  ? formatUsdCents(doneResult.usdCents)
                  : `${formatVesCents(doneResult.vesCents)} (${formatUsdCents(doneResult.usdCents)})`}
              </strong>
            </div>
          </div>

          <div className="space-y-3">
            <Button
              type="button"
              variant="primary"
              onClick={onSuccess}
              className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
            >
              {isContado ? 'Ver en Actividad' : 'Ver mi actividad'}
            </Button>
            {onGoHome && (
              <Button
                type="button"
                variant="secondary"
                onClick={onGoHome}
                className="min-h-[52px] w-full rounded-[16px] text-sm font-bold"
              >
                <Home className="h-4 w-4" />
                <span>Volver al inicio</span>
              </Button>
            )}
          </div>
        </Card>
      </div>
    );
  }

  // Data rows for Screen 3 (DATOS)
  const dataRows: { key: string; label: string; display: string; copyValue: string }[] = activeBank
    ? isBinance
      ? [
          {
            key: 'correo',
            label: 'Correo Binance Pay',
            display: activeBank.accountNumberOrPhone,
            copyValue: sanitizeCopyValue(activeBank.accountNumberOrPhone, 'text'),
          },
          {
            key: 'titular',
            label: 'Titular',
            display: activeBank.accountHolder,
            copyValue: sanitizeCopyValue(activeBank.accountHolder, 'text'),
          },
          {
            key: 'monto_usd',
            label: 'Monto USD',
            display: `$${(totalUsdCents / 100).toFixed(2)} USD`,
            copyValue: (totalUsdCents / 100).toFixed(2),
          },
        ]
      : [
          {
            key: 'beneficiario',
            label: 'Beneficiario',
            display: activeBank.accountHolder,
            copyValue: sanitizeCopyValue(activeBank.accountHolder, 'text'),
          },
          {
            key: 'cedula',
            label: 'Cédula / RIF',
            display: activeBank.taxOrPersonalId,
            copyValue: sanitizeCopyValue(activeBank.taxOrPersonalId, 'id'),
          },
          {
            key: 'banco',
            label: 'Banco',
            display: activeBank.bankCode ? `${activeBank.bankCode} - ${activeBank.bankName}` : activeBank.bankName,
            copyValue: activeBank.bankCode ? `${activeBank.bankCode} - ${activeBank.bankName}` : activeBank.bankName,
          },
          {
            key: 'cuenta_tel',
            label: activeBank.accountType === 'pago_movil' ? 'Teléfono' : 'Cuenta (20 dígitos)',
            display: activeBank.accountNumberOrPhone,
            copyValue: sanitizeCopyValue(activeBank.accountNumberOrPhone, 'numeric'),
          },
          ...(totalVesCents !== null
            ? [
                {
                  key: 'monto_bs',
                  label: 'Monto en Bs',
                  display: formatVesCents(totalVesCents),
                  copyValue: (totalVesCents / 100).toFixed(2),
                },
              ]
            : []),
        ]
    : [];

  return (
    <div className="space-y-4 pb-40 md:pb-6">
      {/* Binance-style Top Bar: Back Arrow (left) · Step Indicator · Help "?" (right) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-label="Atrás"
            onClick={() => {
              if (step > 0) {
                if (!isContado && step === 2) {
                  setStep(0);
                } else {
                  setStep((s) => (s > 0 ? ((s - 1) as WizardStep) : 0));
                }
              } else if (isContado && onCancelContado) {
                onCancelContado();
              } else if (onGoHome) {
                onGoHome();
              }
            }}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] bg-[#0f172a] text-[#f1f5f9] transition hover:border-[#f97316]"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          {/* Compact progress bars */}
          <div className="flex flex-1 items-center justify-center gap-1.5 px-3">
            {(isContado ? [0, 1, 2, 3, 4] : [0, 2, 3, 4]).map((i) => (
              <span
                key={i}
                className={`h-1.5 flex-1 rounded-full transition-all duration-200 ${
                  i <= step ? 'bg-[#f97316]' : 'bg-[#1e293b]'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            aria-label="Ayuda"
            onClick={() => setHelpOpen((v) => !v)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] bg-[#0f172a] text-[#94a3b8] transition hover:text-[#f1f5f9]"
          >
            <HelpCircle className="h-5 w-5" />
          </button>
        </div>

        <h1 className="text-[24px] font-extrabold leading-tight text-[#f1f5f9]">{screenMeta.title}</h1>

        {helpOpen && (
          <div className="rounded-[16px] border border-sky-500/30 bg-sky-500/10 p-3.5 text-xs text-sky-200">
            {screenMeta.help}
          </div>
        )}
      </div>

      {/* CONTADO SCREEN 1: ¿QUÉ VAS A PAGAR? */}
      {isContado && step === 0 && (
        <div className="space-y-4 transition-all duration-200">
          {availableOffers.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-extrabold uppercase tracking-wider text-[#f97316]">
                  🏷️ Tus ofertas
                </p>
                <span className="text-[11px] text-[#94a3b8]">Solo contado · sin bono</span>
              </div>
              {availableOffers.map((offer) => {
                const isSelected = selectedOffer?.id === offer.id;
                const vesCents =
                  bcvQuote?.available && bcvQuote.rate
                    ? convertUsdCentsToVesCents(offer.specialPriceUsdCents, bcvQuote.rate)
                    : null;
                return (
                  <button
                    key={offer.id}
                    type="button"
                    onClick={() => handleSelectOffer(offer)}
                    className={`flex w-full items-center justify-between gap-3 rounded-[16px] border p-4 text-left transition duration-200 ${
                      isSelected
                        ? 'border-[#f97316] bg-orange-500/15 shadow-md shadow-orange-500/15'
                        : 'border-orange-500/35 bg-[#0f172a] hover:border-[#f97316]/70'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-base font-extrabold text-[#f1f5f9]">{offer.name}</p>
                        {offer.savingsUsdCents > 0 && (
                          <Badge tone="success">Ahorras {formatUsdCents(offer.savingsUsdCents)}</Badge>
                        )}
                      </div>
                      <p className="text-xs text-[#94a3b8]">
                        {getServiceDisplayLabel(offer.serviceModality)} · {offer.durationDays}{' '}
                        {offer.serviceModality === 'sesion' ? 'sesión' : 'días'} · Válida hasta {offer.endDate}
                      </p>
                      {offer.note && <p className="text-[11px] text-orange-200/80">{offer.note}</p>}
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-[11px] text-[#94a3b8] line-through">
                        {formatUsdCents(offer.regularPriceUsdCents)}
                      </p>
                      <p className="text-lg font-extrabold text-[#f97316]">
                        {formatUsdCents(offer.specialPriceUsdCents)}
                      </p>
                      {vesCents !== null && <p className="text-[11px] text-slate-300">{formatVesCents(vesCents)}</p>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <div className="space-y-3">
            {availableOffers.length > 0 && (
              <p className="text-xs font-bold uppercase tracking-wider text-[#94a3b8]">
                Tarifas normales
              </p>
            )}
            {CONTADO_SERVICE_OPTIONS.map((opt) => {
              const selected = !selectedOffer && contadoService === opt.id;
              const priceCents = SERVICE_CASH_PRICES_CENTS[opt.id];
              const vesCents =
                bcvQuote?.available && bcvQuote.rate
                  ? convertUsdCentsToVesCents(priceCents, bcvQuote.rate)
                  : null;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelectContadoService(opt.id)}
                  className={`flex w-full items-center justify-between gap-3 rounded-[16px] border p-4 text-left transition duration-200 ${
                    selected
                      ? 'border-[#f97316] bg-orange-500/10 shadow-md shadow-orange-500/10'
                      : 'border-[#1e293b] bg-[#0f172a] hover:border-[#334155]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-base font-extrabold text-[#f1f5f9]">{opt.label}</p>
                      <Badge tone="success">{formatPointsLabel(priceCents)}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-[#94a3b8]">{opt.desc}</p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="text-base font-extrabold text-[#f1f5f9]">{formatUsdCents(priceCents)}</p>
                    {vesCents !== null && <p className="text-xs text-[#f97316]">{formatVesCents(vesCents)}</p>}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Period picker for Mensualidad & Semana */}
          {contadoService === 'mensualidad' && (
            <Card className="space-y-2 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
              <label className="block text-xs font-semibold text-[#94a3b8]">
                Período de la mensualidad *
              </label>
              <input
                type="month"
                value={/^\d{4}-\d{2}$/.test(contadoPeriod) ? contadoPeriod : computePeriodKey('mensualidad')}
                onChange={(e) => setContadoPeriod(e.target.value)}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3.5 text-sm font-bold text-[#f1f5f9] focus:border-[#f97316] focus:outline-none"
              />
              <p className="text-[11px] text-[#94a3b8]">
                Se bloqueará automáticamente si este mes ya está pagado, financiado o en revisión.
              </p>
            </Card>
          )}

          {contadoService === 'semana' && (
            <Card className="space-y-2.5 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
              <p className="text-xs font-semibold text-[#94a3b8]">Período de la semana *</p>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: 'Semana actual', key: computePeriodKey('semana') },
                  { label: 'Próxima semana', key: computePeriodKey('semana', new Date(`${addDaysIso(today, 7)}T12:00:00Z`)) },
                ].map((wk) => (
                  <button
                    key={wk.key}
                    type="button"
                    onClick={() => setContadoPeriod(wk.key)}
                    className={`min-h-[48px] rounded-[14px] border px-3 py-2 text-left text-xs transition ${
                      contadoPeriod === wk.key
                        ? 'border-[#f97316] bg-orange-500/15 text-white'
                        : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                    }`}
                  >
                    <span className="block font-extrabold">{wk.label}</span>
                    <span className="block text-[11px] text-[#94a3b8] tabular-nums">{wk.key}</span>
                  </button>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* CONTADO SCREEN 2: RESUMEN */}
      {isContado && step === 1 && (
        <div className="space-y-4 transition-all duration-200">
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs tabular-nums">
            <div className="flex items-center justify-between">
              <span className="text-[#94a3b8]">Servicio</span>
              <strong className="text-sm text-[#f1f5f9]">
                {selectedOffer ? `${selectedOffer.name} (${getServiceDisplayLabel(contadoService)})` : getServiceDisplayLabel(contadoService)}
              </strong>
            </div>
            {selectedOffer && (
              <div className="flex items-center justify-between">
                <span className="text-[#94a3b8]">Días que activa</span>
                <Badge tone="warning">
                  {selectedOffer.durationDays} {contadoService === 'sesion' ? 'sesión' : 'días'} · Oferta
                </Badge>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-[#94a3b8]">Período</span>
              <strong className="text-[#f1f5f9]">{contadoPeriod || computePeriodKey(contadoService)}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#94a3b8]">{selectedOffer ? 'Precio especial' : 'Precio oficial'}</span>
              <div className="flex items-center gap-2">
                {selectedOffer && (
                  <span className="text-[#94a3b8] line-through">
                    {formatUsdCents(selectedOffer.regularPriceUsdCents)}
                  </span>
                )}
                <strong className="text-[#f1f5f9]">{formatUsdCents(rawTotalUsdCents)}</strong>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#94a3b8]">Recargo</span>
              <Badge tone="success">Sin recargo ($0.00)</Badge>
            </div>
            {appliedBonusCents > 0 && (
              <div className="flex items-center justify-between text-emerald-300">
                <span>🎁 Bono aplicado</span>
                <strong>-{formatUsdCents(appliedBonusCents)}</strong>
              </div>
            )}
            <div className="border-t border-[#1e293b] pt-3">
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-bold text-[#f1f5f9]">Total a pagar</span>
                <span className="text-2xl font-extrabold text-[#f1f5f9]">{formatUsdCents(totalUsdCents)}</span>
              </div>
              <p className="mt-1 text-right text-xs font-semibold text-[#f97316]">
                {totalVesCents !== null && bcvQuote?.rate
                  ? `${formatVesCents(totalVesCents)} · Tasa BCV Bs. ${bcvQuote.rate.toFixed(4)}`
                  : 'Tasa BCV no disponible en este momento'}
              </p>
              <p className="mt-1 text-right text-[11px] text-emerald-300">
                Ganarás {formatPointsLabel(totalUsdCents)} al aprobarse (0,5 pts por cada $1 real)
              </p>
            </div>
          </Card>

          {selectedOffer ? (
            <div className="rounded-[16px] border border-orange-500/30 bg-orange-500/10 p-3.5 text-xs text-orange-200">
              🏷️ Estás usando la oferta <strong>{selectedOffer.name}</strong>. Las ofertas especiales aplican solo de contado y no se combinan con bono de regalo.
            </div>
          ) : (
            rawTotalUsdCents > 0 && maxBonusCents > 0 && (
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[16px] border border-emerald-500/35 bg-emerald-500/10 p-4 text-xs">
                <div>
                  <p className="font-bold text-emerald-200">🎁 Usar mi bono (opcional)</p>
                  <p className="text-[11px] text-emerald-200/80">
                    Descuenta {formatUsdCents(maxBonusCents)} (máx. {maxBonusCoveragePct}% del pago)
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={useBonus}
                  onChange={(e) => setUseBonus(e.target.checked)}
                  className="h-5 w-5 accent-emerald-500"
                />
              </label>
            )
          )}
        </div>
      )}

      {/* CUOTAS SCREEN 1: QUÉ PAGAR */}
      {!isContado && step === 0 && (
        <div className="space-y-3 transition-all duration-200">
          {sortedInstallments.length > 1 && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setSelectedIds(sortedInstallments.map((i) => i.id))}
                className="rounded-[12px]"
              >
                Liquidar todo ({sortedInstallments.length})
              </Button>
            </div>
          )}

          {sortedInstallments.length === 0 ? (
            <Card className="rounded-[16px] border-[#1e293b] bg-[#0f172a] p-5 text-center">
              <p className="text-sm font-bold text-emerald-300">
                ¡Estás al día! No tienes cuotas pendientes de Alba Credit.
              </p>
            </Card>
          ) : (
            <div className="space-y-3">
              {sortedInstallments.map((inst) => {
                const checked = selectedIds.includes(inst.id);
                const overdue = inst.dueDate < today;
                const ves =
                  bcvQuote?.available && bcvQuote.rate
                    ? convertUsdCentsToVesCents(inst.remainingUsdCents, bcvQuote.rate)
                    : null;
                return (
                  <label
                    key={inst.id}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-[16px] border p-4 transition duration-200 ${
                      checked
                        ? 'border-[#f97316] bg-orange-500/10'
                        : 'border-[#1e293b] bg-[#0f172a]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleId(inst.id)}
                        className="h-5 w-5 accent-[#f97316]"
                      />
                      <div>
                        <p className="text-sm font-extrabold text-[#f1f5f9]">
                          Cuota {inst.installmentNumber}/{inst.totalInstallments}
                        </p>
                        <p className="text-xs text-[#94a3b8]">Vence {formatShortDate(inst.dueDate)}</p>
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="text-sm font-extrabold text-[#f1f5f9]">{formatUsdCents(inst.remainingUsdCents)}</p>
                      {ves !== null && <p className="text-xs text-[#94a3b8]">{formatVesCents(ves)}</p>}
                      {overdue && <Badge tone="danger" className="mt-1">Vencida</Badge>}
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {legacyFiadoDebtUsd > 0 && (
            <div className="rounded-[16px] border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
              Tienes un <strong>Fiado anterior</strong> pendiente de{' '}
              <strong>${legacyFiadoDebtUsd.toFixed(2)} USD</strong>. Puedes abonarlo directamente en caja.
            </div>
          )}

          {rawTotalUsdCents > 0 && maxBonusCents > 0 && (
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[16px] border border-emerald-500/35 bg-emerald-500/10 p-4 text-xs">
              <div>
                <p className="font-bold text-emerald-200">🎁 Usar mi bono de regalo (opcional)</p>
                <p className="text-[11px] text-emerald-200/80">
                  Descuenta hasta {formatUsdCents(maxBonusCents)} (máx. {maxBonusCoveragePct}% del pago)
                </p>
              </div>
              <input
                type="checkbox"
                checked={useBonus}
                onChange={(e) => setUseBonus(e.target.checked)}
                className="h-5 w-5 accent-emerald-500"
              />
            </label>
          )}

          {totalUsdCents > 0 && (
            <Card className="rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 tabular-nums">
              <p className="text-xs text-[#94a3b8]">
                Total a pagar ({selectedList.length} cuota{selectedList.length > 1 ? 's' : ''})
                {appliedBonusCents > 0 ? ` · Bono -${formatUsdCents(appliedBonusCents)}` : ''}
              </p>
              <p className="mt-1 text-2xl font-extrabold text-[#f1f5f9]">{formatUsdCents(totalUsdCents)}</p>
              <p className="mt-0.5 text-xs font-semibold text-[#f97316]">
                {totalVesCents !== null && bcvQuote?.rate
                  ? `${formatVesCents(totalVesCents)} · Tasa BCV Bs. ${bcvQuote.rate.toFixed(4)}`
                  : 'Tasa BCV no disponible en este momento'}
              </p>
            </Card>
          )}

          {totalUsdCents > 0 && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => setGymPayOpen(true)}
              className="min-h-[48px] w-full rounded-[16px]"
            >
              <Store className="h-4 w-4" />
              <span>Pagaré en el gimnasio</span>
            </Button>
          )}
        </div>
      )}

      {/* SHARED SCREEN: MÉTODO (step 2) */}
      {step === 2 && (
        <div className="space-y-4 transition-all duration-200">
          {/* Pill Selector: Bs | Binance */}
          <div className="grid grid-cols-2 gap-1.5 rounded-full border border-[#1e293b] bg-[#0f172a] p-1">
            <button
              type="button"
              onClick={() => {
                setPayChannel('bs');
                const firstBs = sortedBanks.find((x) => x.accountType !== 'binance');
                if (firstBs) setSelectedBankId(firstBs.id);
              }}
              className={`min-h-[44px] rounded-full text-sm font-extrabold transition duration-200 ${
                payChannel === 'bs' ? 'bg-[#f97316] text-slate-950 shadow' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
              }`}
            >
              Bs
            </button>
            <button
              type="button"
              onClick={() => {
                setPayChannel('binance');
                const firstBin = sortedBanks.find((x) => x.accountType === 'binance');
                if (firstBin) setSelectedBankId(firstBin.id);
              }}
              className={`min-h-[44px] rounded-full text-sm font-extrabold transition duration-200 ${
                payChannel === 'binance' ? 'bg-[#f97316] text-slate-950 shadow' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
              }`}
            >
              Binance
            </button>
          </div>

          {sortedBanks.length === 0 ? (
            <Card className="space-y-3 rounded-[16px] border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
              <p className="font-bold">El gimnasio aún no publicó métodos de pago activos.</p>
              <p>Escríbenos por WhatsApp para recibir los datos actualizados.</p>
              <a
                href="https://wa.me/584120000000?text=Hola%20Alba%20Fitness%2C%20necesito%20los%20datos%20para%20pagar%20mi%20cuota"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-emerald-500 px-4 text-xs font-bold text-slate-950"
              >
                Escribir por WhatsApp
              </a>
            </Card>
          ) : filteredBanks.length === 0 ? (
            <Card className="rounded-[16px] border-[#1e293b] bg-[#0f172a] p-5 text-center text-xs text-[#94a3b8]">
              No hay métodos activos en {payChannel === 'binance' ? 'Binance Pay' : 'Bolívares (Bs)'} en este momento.
            </Card>
          ) : (
            <div className="space-y-3">
              {filteredBanks.map((b) => {
                const selected = activeBank?.id === b.id;
                const isLastUsed = lastUsedBankId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedBankId(b.id)}
                    className={`flex w-full items-center gap-3.5 rounded-[16px] border p-4 text-left transition duration-200 ${
                      selected
                        ? 'border-[#f97316] bg-orange-500/10 shadow-md shadow-orange-500/10'
                        : 'border-[#1e293b] bg-[#0f172a] hover:border-[#334155]'
                    }`}
                  >
                    <BankLogo code={b.bankCode} binance={b.accountType === 'binance'} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-extrabold text-[#f1f5f9]">{b.label || b.bankName}</p>
                        {isLastUsed && <Badge tone="info">Usado por última vez</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-[#94a3b8]">{getMethodTypeLabel(b)}</p>
                    </div>
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                        selected ? 'border-[#f97316] bg-[#f97316] text-slate-950' : 'border-[#334155]'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SHARED SCREEN: DATOS (step 3) */}
      {step === 3 && activeBank && (
        <div className="space-y-3 transition-all duration-200">
          {/* Large Total Header */}
          <Card className="space-y-1 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-center tabular-nums">
            <p className="text-xs font-semibold text-[#94a3b8]">Total exacto a transferir</p>
            <p className="text-3xl font-extrabold text-[#f1f5f9]">
              {isBinance
                ? `${formatUsdCents(totalUsdCents)} USD`
                : totalVesCents !== null
                  ? formatVesCents(totalVesCents)
                  : formatUsdCents(totalUsdCents)}
            </p>
            {!isBinance && totalVesCents !== null && (
              <p className="text-xs text-[#94a3b8]">
                Equivalente a {formatUsdCents(totalUsdCents)} · BCV Bs. {bcvQuote?.rate?.toFixed(4)}
              </p>
            )}
          </Card>

          {/* Method identity + Cambiar método */}
          <div className="flex items-center justify-between gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <BankLogo code={activeBank.bankCode} binance={isBinance} />
              <div className="min-w-0">
                <p className="truncate text-sm font-extrabold text-[#f1f5f9]">
                  {activeBank.label || activeBank.bankName}
                </p>
                <p className="text-xs text-[#94a3b8]">{getMethodTypeLabel(activeBank)}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="shrink-0 rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-xs font-bold text-[#f97316] hover:border-[#f97316]"
            >
              Cambiar método
            </button>
          </div>

          {/* Copiar todo button above individual boxes */}
          <button
            type="button"
            onClick={handleCopyAll}
            className="press-scale flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[16px] border border-[#f97316]/50 bg-orange-500/10 px-4 text-sm font-extrabold text-[#f97316] transition duration-200 hover:bg-orange-500/15"
          >
            {copiedKey === 'copy_all' ? (
              <>
                <Check className="h-4 w-4 text-emerald-400" />
                <span className="text-emerald-400">Copiado</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" />
                <span>Copiar todo</span>
              </>
            )}
          </button>

          {/* Individual Copy Boxes */}
          <div className="space-y-3">
            {dataRows.map((row) => {
              const isCopied = copiedKey === row.key;
              return (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-3 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-[#94a3b8]">{row.label}</p>
                    <p className="mt-0.5 select-all break-all text-base font-extrabold text-[#f1f5f9] tabular-nums">
                      {row.display}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Copiar ${row.label}`}
                    onClick={() => copyTextWithFeedback(row.key, row.copyValue)}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition duration-200 ${
                      isCopied
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400'
                        : 'border-[#1e293b] bg-[#090b10] text-[#f1f5f9] hover:border-[#f97316]'
                    }`}
                  >
                    {isCopied ? <Check className="h-5 w-5" /> : <Copy className="h-5 w-5" />}
                  </button>
                </div>
              );
            })}
          </div>

          {activeBank.instructions && (
            <div className="rounded-[16px] border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
              {activeBank.instructions}
            </div>
          )}
        </div>
      )}

      {/* SHARED SCREEN: REFERENCIA (step 4, slides in 260ms) */}
      {step === 4 && activeBank && (
        <div className="animate-alba-drawer space-y-4">
          <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            {/* Reference / Order ID + Paste Button */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">
                {isBinance ? 'ID de la orden Binance Pay *' : 'Número de referencia *'}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode={isBinance ? 'text' : 'numeric'}
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder={isBinance ? 'Ej. 283940192837' : 'Últimos dígitos o referencia completa'}
                  className="min-h-[48px] min-w-0 flex-1 rounded-[14px] border border-[#334155] bg-[#090b10] px-3.5 text-sm font-bold text-[#f1f5f9] placeholder:text-slate-500 focus:border-[#f97316] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handlePasteReference}
                  className="flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-[14px] border border-[#334155] bg-[#090b10] px-3.5 text-xs font-extrabold text-[#f97316] hover:border-[#f97316]"
                >
                  <ClipboardPaste className="h-4 w-4" />
                  <span>Pegar</span>
                </button>
              </div>
            </div>

            {/* Origin Bank (Bs only, hidden for Binance) */}
            {!isBinance && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">
                  Banco desde el que pagaste *
                </label>
                <select
                  aria-label="Banco desde el que pagaste"
                  value={originBank}
                  onChange={(e) => setOriginBank(e.target.value)}
                  className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-[#f1f5f9]"
                >
                  <option value="">Selecciona tu banco</option>
                  {Object.entries(VE_BANKS).map(([code, name]) => (
                    <option key={code} value={name}>
                      {code} · {name}
                    </option>
                  ))}
                  <option value="Otro banco">Otro banco</option>
                </select>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyInput
                label={isBinance ? 'Monto pagado (USD) *' : 'Monto pagado (Bs) *'}
                currency={isBinance ? 'USD' : 'VES'}
                value={reportedAmount}
                onChange={setReportedAmount}
                placeholder={
                  isBinance
                    ? (totalUsdCents / 100).toFixed(2)
                    : totalVesCents
                      ? (totalVesCents / 100).toFixed(2)
                      : '0.00'
                }
              />
              <Input
                label="Fecha del pago *"
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>

            {/* Optional Receipt */}
            <div className="space-y-2.5 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4">
              <p className="text-xs font-semibold text-[#94a3b8]">
                {receiptImage ? 'Comprobante adjunto listo' : 'Comprobante (opcional)'}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="press-scale flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[12px] border border-[#334155] bg-[#0f172a] text-xs font-bold text-[#f1f5f9] hover:border-[#f97316]">
                  <Upload className="h-4 w-4 text-[#f97316]" />
                  <span>Subir</span>
                  <input type="file" accept="image/*" onChange={handleReceiptFile} className="hidden" />
                </label>
                <label className="press-scale flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[12px] border border-[#334155] bg-[#0f172a] text-xs font-bold text-[#f1f5f9] hover:border-[#f97316]">
                  <Camera className="h-4 w-4 text-[#f97316]" />
                  <span>Foto</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleReceiptFile}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {submitError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                <span>{submitError}</span>
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="inline-flex items-center gap-1 font-extrabold text-white underline"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Reintentar</span>
                </button>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* FIXED 56PX PRIMARY CTA ABOVE BOTTOM NAV (never covers content thanks to pb-40) */}
      <div className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-0 right-0 z-30 border-t border-[#1e293b]/80 bg-[#090b10]/95 px-4 py-3 backdrop-blur-md md:static md:border-t-0 md:bg-transparent md:px-0 md:py-0">
        <div className="mx-auto max-w-4xl">
          {step === 0 && (
            <Button
              type="button"
              variant="primary"
              disabled={isContado ? !contadoPeriod.trim() : selectedList.length === 0}
              onClick={() => setStep(isContado ? 1 : 2)}
              className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
            >
              Continuar
            </Button>
          )}
          {isContado && step === 1 && (
            <Button
              type="button"
              variant="primary"
              onClick={() => setStep(2)}
              className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
            >
              Elegir método de pago
            </Button>
          )}
          {step === 2 && (
            <Button
              type="button"
              variant="primary"
              disabled={!activeBank}
              onClick={() => setStep(3)}
              className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
            >
              Continuar
            </Button>
          )}
          {step === 3 && (
            <Button
              type="button"
              variant="primary"
              disabled={!activeBank}
              onClick={enterReferenceStep}
              className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
            >
              Ya pagué
            </Button>
          )}
          {step === 4 && (
            <div className="space-y-2">
              {!hasValidBcv && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-rose-500/50 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200"
                >
                  <span className="min-w-0 flex-1 font-semibold">
                    {bcvQuote?.warning || 'No hay una tasa oficial BCV vigente disponible en este momento.'}
                  </span>
                  {onRetryBcv && (
                    <button
                      type="button"
                      disabled={retryingBcv}
                      onClick={handleRetryBcvClick}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl bg-rose-500/25 px-3 text-xs font-extrabold text-white hover:bg-rose-500/35 disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${retryingBcv ? 'animate-spin' : ''}`} />
                      <span>{retryingBcv ? 'Cargando...' : 'Reintentar'}</span>
                    </button>
                  )}
                </div>
              )}

              <Button
                type="button"
                variant="primary"
                loading={submitting}
                disabled={!isStep4Valid || submitting || !online || !hasValidBcv}
                onClick={handleSubmit}
                className="min-h-[56px] w-full rounded-[16px] text-base font-extrabold"
              >
                Enviar para revisión
              </Button>

              {!submitting && submitBlockedReason && (
                <p
                  role="status"
                  aria-live="polite"
                  className="text-center text-xs font-semibold text-amber-300"
                >
                  {submitBlockedReason}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pay at Gym Info Modal */}
      <Modal open={gymPayOpen} onClose={() => setGymPayOpen(false)} title="Pagar en el gimnasio">
        <div className="space-y-4 text-sm">
          <p className="text-[#94a3b8]">
            Muestra este monto en recepción. El encargado registrará tu pago y recibirás tu recibo al instante.
          </p>
          <div className="rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4 text-center tabular-nums">
            <p className="text-xs text-[#94a3b8]">Monto a cancelar ({selectedList.length} cuota/s)</p>
            <p className="mt-1 text-3xl font-extrabold text-[#f1f5f9]">{formatUsdCents(totalUsdCents)}</p>
            {totalVesCents !== null && bcvQuote?.rate && (
              <p className="mt-1 text-xs font-semibold text-[#f97316]">
                {formatVesCents(totalVesCents)} @ BCV Bs. {bcvQuote.rate.toFixed(4)}
              </p>
            )}
          </div>
          <p className="text-xs text-amber-300">
            Nota: este aviso es solo informativo y no marca tus cuotas como pagadas hasta que las canceles en caja.
          </p>
          <Button variant="primary" onClick={() => setGymPayOpen(false)} className="min-h-[48px] w-full rounded-[16px]">
            Entendido
          </Button>
        </div>
      </Modal>
    </div>
  );
};
