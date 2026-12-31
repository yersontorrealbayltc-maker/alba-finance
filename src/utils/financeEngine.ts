import type {
  CreditStatus,
  FiadoAccount,
  FiadoModality,
  GymCreditConfig,
  ReliabilityLevel,
  ReputationTier,
} from '../types';

export function formatMoney(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `$${safe.toFixed(2)}`;
}

export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(baseDateIso: string | null, days: number): string {
  const base = baseDateIso ? new Date(`${baseDateIso.slice(0, 10)}T12:00:00`) : new Date();
  base.setDate(base.getDate() + days);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysOverdue(dueDateIso: string | null): number {
  if (!dueDateIso) return 0;
  const due = new Date(`${dueDateIso.slice(0, 10)}T23:59:59`);
  const now = new Date();
  const diffMs = now.getTime() - due.getTime();
  if (diffMs <= 0) return 0;
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

export function daysUntilDue(dueDateIso: string | null): number | null {
  if (!dueDateIso) return null;
  const today = new Date(`${todayIsoDate()}T00:00:00`);
  const due = new Date(`${dueDateIso.slice(0, 10)}T00:00:00`);
  return Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'Sin vencimiento';
  const clean = iso.slice(0, 10);
  const parts = clean.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function computePeriodKey(modality: FiadoModality, date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  if (modality === 'sesion') return `SES-${y}-${m}-${d}`;
  if (modality === 'semana') {
    const startOfYear = new Date(y, 0, 1);
    const week = Math.ceil(((date.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7);
    return `SEM-${y}-W${String(week).padStart(2, '0')}`;
  }
  return `MES-${y}-${m}`;
}

export function getModalityPrice(modality: FiadoModality, config: GymCreditConfig): number {
  if (modality === 'sesion') return config.sessionPrice;
  if (modality === 'semana') return config.weekPrice;
  return config.monthPrice;
}

export function getModalityLabel(modality: FiadoModality): string {
  if (modality === 'sesion') return 'Sesión de entrenamiento';
  if (modality === 'semana') return 'Plan semanal';
  return 'Mensualidad';
}

export function getLevelLabel(level: ReliabilityLevel): string {
  switch (level) {
    case 'nuevo':
      return 'Nuevo';
    case 'basico':
      return 'Básico';
    case 'confiable':
      return 'Confiable';
    case 'preferencial':
      return 'Preferencial';
  }
}

export function getReputationLabel(tier: ReputationTier): { label: string; levelNum: number; color: string } {
  switch (tier) {
    case 'bronce':
      return { label: 'Bronce · Inicial', levelNum: 1, color: 'text-amber-400' };
    case 'plata':
      return { label: 'Plata · Cumplidor', levelNum: 2, color: 'text-slate-300' };
    case 'oro':
      return { label: 'Oro · Confiable', levelNum: 3, color: 'text-yellow-400' };
    case 'platino':
      return { label: 'Platino · Excelente', levelNum: 4, color: 'text-emerald-400' };
  }
}

export function deriveLevelFromPayments(onTimePayments: number, currentDelays: number): {
  level: ReliabilityLevel;
  tier: ReputationTier;
} {
  if (currentDelays > 0) {
    return { level: 'nuevo', tier: 'bronce' };
  }
  if (onTimePayments >= 12) {
    return { level: 'preferencial', tier: 'platino' };
  }
  if (onTimePayments >= 6) {
    return { level: 'confiable', tier: 'oro' };
  }
  if (onTimePayments >= 3) {
    return { level: 'basico', tier: 'plata' };
  }
  return { level: 'nuevo', tier: 'bronce' };
}

export interface DelinquencyEvaluation {
  overdueDays: number;
  stageLabel: string;
  recommendedStatus: CreditStatus;
  canTakeNewCredit: boolean;
  canAccessGym: boolean;
  lateFeeDue: number;
  badgeClass: string;
}

export function evaluateDelinquency(
  account: FiadoAccount,
  config: GymCreditConfig
): DelinquencyEvaluation {
  if (account.currentDebt <= 0) {
    return {
      overdueDays: 0,
      stageLabel: 'Al día',
      recommendedStatus: 'activa',
      canTakeNewCredit: account.creditStatus === 'activa' && account.availableCredit > 0,
      canAccessGym: true,
      lateFeeDue: 0,
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    };
  }

  const overdue = daysOverdue(account.paymentDueDate);
  if (overdue === 0) {
    const until = daysUntilDue(account.paymentDueDate);
    if (until !== null && until <= 2) {
      return {
        overdueDays: 0,
        stageLabel: until === 0 ? 'Vence hoy' : `Vence en ${until} día${until === 1 ? '' : 's'}`,
        recommendedStatus: 'activa',
        canTakeNewCredit: account.creditStatus === 'activa',
        canAccessGym: true,
        lateFeeDue: 0,
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    }
    return {
      overdueDays: 0,
      stageLabel: 'Al día',
      recommendedStatus: 'activa',
      canTakeNewCredit: account.creditStatus === 'activa',
      canAccessGym: true,
      lateFeeDue: 0,
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    };
  }

  if (overdue <= config.graceDays) {
    return {
      overdueDays: overdue,
      stageLabel: `Gracia (${overdue}d retraso)`,
      recommendedStatus: 'activa',
      canTakeNewCredit: overdue < config.suspendAfterDays,
      canAccessGym: true,
      lateFeeDue: 0,
      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    };
  }

  if (overdue <= config.blockAfterDays) {
    return {
      overdueDays: overdue,
      stageLabel: `Crédito suspendido (${overdue}d)`,
      recommendedStatus: 'suspendida',
      canTakeNewCredit: false,
      canAccessGym: true,
      lateFeeDue: 0,
      badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
    };
  }

  if (overdue <= 14) {
    return {
      overdueDays: overdue,
      stageLabel: `Mora · Cargo ${formatMoney(config.lateFeeAmount)} (${overdue}d)`,
      recommendedStatus: 'bloqueada',
      canTakeNewCredit: false,
      canAccessGym: false,
      lateFeeDue: account.lateFeeAppliedForPeriod ? 0 : config.lateFeeAmount,
      badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    };
  }

  if (overdue <= 30) {
    return {
      overdueDays: overdue,
      stageLabel: `Bloqueo y revisión (${overdue}d)`,
      recommendedStatus: 'bloqueada',
      canTakeNewCredit: false,
      canAccessGym: false,
      lateFeeDue: account.lateFeeAppliedForPeriod ? 0 : config.lateFeeAmount,
      badgeClass: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
    };
  }

  return {
    overdueDays: overdue,
    stageLabel: `Mora grave (${overdue}d)`,
    recommendedStatus: 'mora_grave',
    canTakeNewCredit: false,
    canAccessGym: false,
    lateFeeDue: account.lateFeeAppliedForPeriod ? 0 : config.lateFeeAmount,
    badgeClass: 'bg-red-600/25 text-red-200 border-red-500/50',
  };
}

export function buildWhatsAppReminderUrl(
  phone: string,
  customerName: string,
  amountDue: number,
  concept: string,
  dueDateIso: string | null
): { url: string; message: string } {
  const cleanPhone = phone.replace(/[^\d]/g, '');
  const message =
    `¡Hola ${customerName}! 💪 Te recordamos que tienes un pago pendiente en *Alba Fitness*.\n\n` +
    `*Monto:* ${formatMoney(amountDue)}\n` +
    `*Concepto:* ${concept}\n` +
    `*Fecha de vencimiento:* ${formatShortDate(dueDateIso)}\n\n` +
    `Puedes realizar tu pago y mantener tu cuenta al día.\n` +
    `¡Gracias por formar parte de Alba Fitness! 🧡`;
  const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
  return { url, message };
}

export function generateReceiptId(): string {
  const now = new Date();
  const y = String(now.getFullYear()).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `AF-${y}${m}${d}-${rand}`;
}

export async function compressImageToDataUrl(file: File | Blob, maxSize = 360, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagen inválido'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
