import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  FileText,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  entryAmountCents,
  inferLedgerOrigin,
  type FinanceMetricsResult,
  type LedgerOrigin,
  type UnifiedLedgerEntry,
} from '../../../shared/albaCredit/financeMetricsEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { albaCreditApi } from '../../services/albaCreditClient';
import { saveDistributionConfig } from '../../services/firestoreService';
import type { FinanceDistributionConfig } from '../../types';
import { downloadCsv } from '../../utils/csvExport';
import { compressImageToDataUrl, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { openPrintablePdf } from '../../utils/pdfExport';
import { Badge, Button, Card, DateRange, EmptyState, Input, MoneyInput } from '../ui/Primitives';
import { BottomSheet, Modal } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';
import { OwnerFiscalTab } from './OwnerFiscalTab';
import { OwnerInflationTab } from './OwnerInflationTab';

export type FinanzasTab = 'balance' | 'movimientos' | 'gastos' | 'proyeccion' | 'impuestos' | 'inflacion';
export type PeriodPreset = 'hoy' | '7d' | 'mes' | 'anio' | 'personalizado';

interface Props {
  initialTab?: FinanzasTab;
  openExpenseOnMount?: boolean;
  period: PeriodPreset;
  onPeriodChange: (p: PeriodPreset) => void;
  customFrom: string;
  customTo: string;
  onCustomRangeChange: (from: string, to: string) => void;
  ledger: UnifiedLedgerEntry[];
  metrics: FinanceMetricsResult;
  distConfig: FinanceDistributionConfig;
  onDistConfigChange: (next: FinanceDistributionConfig) => void;
  bcvRate: number | null;
}

const EXPENSE_CATEGORIES = [
  'Alquiler',
  'Servicios (Luz/Agua/Internet)',
  'Mantenimiento y Equipos',
  'Limpieza e Insumos',
  'Nómina / Entrenadores',
  'Marketing',
  'Otro gasto',
];

const PAYMENT_METHODS = ['Efectivo USD', 'Efectivo Bs', 'Pago móvil', 'Transferencia', 'Binance Pay'];

const ORIGIN_LABELS: Record<LedgerOrigin, string> = {
  contado_app: 'Contado app',
  contado_caja: 'Contado caja',
  cuota: 'Cuota',
  recargo: 'Recargo',
  mora: 'Mora',
  fiado_anterior: 'Fiado anterior',
  gasto: 'Gasto',
  reverso: 'Reverso',
};

export const OwnerFinanzasModule: React.FC<Props> = ({
  initialTab = 'balance',
  openExpenseOnMount = false,
  period,
  onPeriodChange,
  customFrom,
  customTo,
  onCustomRangeChange,
  ledger,
  metrics,
  distConfig,
  onDistConfigChange,
  bcvRate,
}) => {
  const toast = useToast();
  const today = todayIsoDate();

  const [tab, setTab] = useState<FinanzasTab>(initialTab);
  const [originFilter, setOriginFilter] = useState<string>('todos');
  const [methodFilter, setMethodFilter] = useState<string>('todos');
  const [search, setSearch] = useState('');

  // Movement detail + reverse BottomSheet
  const [selectedEntry, setSelectedEntry] = useState<UnifiedLedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  // Expense form BottomSheet
  const [expenseOpen, setExpenseOpen] = useState(openExpenseOnMount);
  const [expAmount, setExpAmount] = useState('');
  const [expCategory, setExpCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [expMethod, setExpMethod] = useState(PAYMENT_METHODS[0]);
  const [expDate, setExpDate] = useState(today);
  const [expDesc, setExpDesc] = useState('');
  const [expReceipt, setExpReceipt] = useState('');
  const [expRecurring, setExpRecurring] = useState(false);
  const [expHasInvoice, setExpHasInvoice] = useState(false);
  const [expInvoiceNumber, setExpInvoiceNumber] = useState('');
  const [savingExp, setSavingExp] = useState(false);

  // Distribution saving
  const [savingDist, setSavingDist] = useState(false);

  // Verificar cuadre modal
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<{
    checkedAt: string;
    balanced: boolean;
    differenceCount: number;
    differences: Array<{ code: string; severity: 'alta' | 'media'; title: string; detail: string }>;
  } | null>(null);

  // Carga histórica (Backfill preview -> confirm apply)
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [backfillLoading, setBackfillLoading] = useState(false);
  const [backfillPreview, setBackfillPreview] = useState<{
    missingCount: number;
    totalMissingUsdCents: number;
    items: Array<{ id: string; origin: string; category: string; customerName: string; amountUsdCents: number; date: string; description: string }>;
  } | null>(null);
  const [backfillApplying, setBackfillApplying] = useState(false);

  const availableMethods = useMemo(() => {
    const set = new Set<string>();
    ledger.forEach((e) => {
      if (e.method) set.add(e.method);
    });
    return Array.from(set).sort();
  }, [ledger]);

  const filteredMovements = useMemo(() => {
    return ledger.filter((e) => {
      if (e.status === 'rechazado') return false;
      const orig = inferLedgerOrigin(e);
      if (originFilter !== 'todos' && orig !== originFilter) return false;
      if (methodFilter !== 'todos' && (e.method || '') !== methodFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${e.description || ''} ${e.category || ''} ${e.customerName || ''} ${e.method || ''} ${e.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledger, originFilter, methodFilter, search]);

  // Group movements by day
  const groupedByDay = useMemo(() => {
    const map = new Map<string, UnifiedLedgerEntry[]>();
    for (const e of filteredMovements) {
      const day = (e.date || e.createdAt || today).slice(0, 10);
      const list = map.get(day) || [];
      list.push(e);
      map.set(day, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredMovements, today]);

  const expenseEntries = useMemo(
    () => ledger.filter((e) => e.kind === 'gasto' && e.status === 'pagado'),
    [ledger]
  );

  const projectionChartData = useMemo(
    () =>
      metrics.projection.map((p) => ({
        name: p.label,
        real: p.actualCents !== null ? Number((p.actualCents / 100).toFixed(2)) : null,
        estimado: Number((p.estimatedCents / 100).toFixed(2)),
      })),
    [metrics.projection]
  );

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(String(expAmount).replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) {
      toast.warning('Ingresa un monto de gasto válido');
      return;
    }
    setSavingExp(true);
    try {
      await albaCreditApi.createExpense({
        amountUsdCents: Math.round(num * 100),
        category: expCategory,
        method: expMethod,
        date: expDate,
        description: expDesc.trim() || expCategory,
        receiptImageDataUrl: expReceipt,
        recurringMonthly: expRecurring,
        hasInvoice: expHasInvoice,
        invoiceNumber: expHasInvoice ? expInvoiceNumber.trim() : '',
      });
      setExpAmount('');
      setExpDesc('');
      setExpReceipt('');
      setExpRecurring(false);
      setExpHasInvoice(false);
      setExpInvoiceNumber('');
      setExpenseOpen(false);
      toast.success('Gasto registrado', expRecurring ? 'Se repetirá automáticamente cada mes.' : 'Caja actualizada.');
    } catch (err) {
      toast.error('No se pudo registrar el gasto', err instanceof Error ? err.message : '');
    } finally {
      setSavingExp(false);
    }
  };

  const handleExpenseFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file, 720, 0.72);
      setExpReceipt(dataUrl);
      toast.success('Comprobante cargado');
    } catch {
      toast.error('No se pudo procesar la imagen');
    }
  };

  const handleReverseEntry = async () => {
    if (!selectedEntry) return;
    if (reverseReason.trim().length < 6) {
      toast.warning('Escribe un motivo claro (mínimo 6 caracteres)');
      return;
    }
    setReversing(true);
    try {
      if (selectedEntry.paymentReportId) {
        await albaCreditApi.reversePaymentReport(selectedEntry.paymentReportId, reverseReason.trim());
      } else {
        await albaCreditApi.reverseLedgerEntry(selectedEntry.id, reverseReason.trim());
      }
      setReverseReason('');
      setSelectedEntry(null);
      toast.success('Reverso aplicado', 'Se creó el asiento compensatorio y se actualizó la caja.');
    } catch (err) {
      toast.error('No se pudo reversar', err instanceof Error ? err.message : '');
    } finally {
      setReversing(false);
    }
  };

  const handleSaveDistribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (distConfig.personalPercent + distConfig.gymPercent + distConfig.reservePercent !== 100) {
      toast.warning('Los porcentajes deben sumar exactamente 100%');
      return;
    }
    setSavingDist(true);
    try {
      await saveDistributionConfig({ ...distConfig, updatedAt: new Date().toISOString() });
      toast.success('Reparto actualizado');
    } catch {
      toast.error('Error guardando reparto');
    } finally {
      setSavingDist(false);
    }
  };

  const handleCheckReconcile = async () => {
    setReconcileOpen(true);
    setReconcileLoading(true);
    try {
      const res = await albaCreditApi.checkReconcile();
      setReconcileResult(res);
    } catch (err) {
      toast.error('Error verificando cuadre', err instanceof Error ? err.message : '');
    } finally {
      setReconcileLoading(false);
    }
  };

  const handleOpenBackfill = async () => {
    setBackfillOpen(true);
    setBackfillLoading(true);
    try {
      const prev = await albaCreditApi.previewBackfill();
      setBackfillPreview(prev);
    } catch (err) {
      toast.error('Error consultando carga histórica', err instanceof Error ? err.message : '');
    } finally {
      setBackfillLoading(false);
    }
  };

  const handleApplyBackfill = async () => {
    setBackfillApplying(true);
    try {
      const res = await albaCreditApi.applyBackfill();
      toast.success('Carga histórica aplicada', `Se registraron ${res.writtenCount} movimiento(s) sin duplicar.`);
      setBackfillOpen(false);
    } catch (err) {
      toast.error('Error aplicando carga histórica', err instanceof Error ? err.message : '');
    } finally {
      setBackfillApplying(false);
    }
  };

  const handleExportCsv = () => {
    downloadCsv(
      `alba-finanzas-${today}.csv`,
      ['Fecha', 'Tipo', 'Origen', 'Estado', 'Categoría', 'Cliente', 'Método', 'Monto USD', 'Descripción'],
      filteredMovements.map((e) => [
        (e.date || e.createdAt).slice(0, 10),
        e.kind,
        ORIGIN_LABELS[inferLedgerOrigin(e)],
        e.status,
        e.category,
        e.customerName || '',
        e.method || '',
        (entryAmountCents(e) / 100).toFixed(2),
        e.description,
      ])
    );
    toast.success('CSV exportado');
  };

  const handleExportPdf = () => {
    openPrintablePdf({
      title: `Reporte Financiero · Alba Fitness`,
      subtitle: `Período: ${period.toUpperCase()} · Generado el ${formatShortDate(today)}`,
      summaryRows: [
        { label: 'Dinero real en caja', value: formatUsdCents(metrics.cashInBoxCents) },
        { label: 'Por confirmar', value: formatUsdCents(metrics.pendingConfirmCents) },
        { label: 'Entradas del período', value: formatUsdCents(metrics.periodIncomeCents) },
        { label: 'Salidas del período', value: formatUsdCents(metrics.periodExpenseCents) },
        { label: 'Neto del período', value: formatUsdCents(metrics.periodNetCents) },
        { label: 'Por cobrar total', value: formatUsdCents(metrics.totalReceivableCents) },
        { label: 'Vencido', value: formatUsdCents(metrics.overdueTotalCents) },
        {
          label: `Reparto (${distConfig.personalPercent}/${distConfig.gymPercent}/${distConfig.reservePercent})`,
          value: `Personal ${formatUsdCents(metrics.distributionOnCash.personalCents)} · Gym ${formatUsdCents(metrics.distributionOnCash.gymCents)} · Reserva ${formatUsdCents(metrics.distributionOnCash.reserveCents)}`,
        },
      ],
      tableHeaders: ['Fecha', 'Origen', 'Estado', 'Método', 'Monto', 'Descripción'],
      tableRows: filteredMovements.slice(0, 60).map((e) => [
        formatShortDate(e.date || e.createdAt),
        ORIGIN_LABELS[inferLedgerOrigin(e)],
        e.status,
        e.method || '—',
        formatUsdCents(entryAmountCents(e)),
        e.description,
      ]),
    });
  };

  return (
    <div className="space-y-4">
      {/* Period Selector + Export CSV / PDF */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'hoy', label: 'Hoy' },
              { id: '7d', label: '7 días' },
              { id: 'mes', label: 'Mes' },
              { id: 'anio', label: 'Año' },
              { id: 'personalizado', label: 'Rango' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPeriodChange(p.id)}
              className={`min-h-[38px] rounded-[12px] px-3 text-xs font-extrabold transition ${
                period === p.id
                  ? 'bg-[#f97316] text-slate-950'
                  : 'border border-[#1e293b] bg-[#0f172a] text-[#94a3b8] hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={handleExportCsv}>
            <Download className="h-3.5 w-3.5" />
            <span>Exportar CSV</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={handleExportPdf}>
            <FileText className="h-3.5 w-3.5" />
            <span>Descargar PDF</span>
          </Button>
        </div>
      </div>

      {period === 'personalizado' && (
        <DateRange from={customFrom} to={customTo} onChange={onCustomRangeChange} />
      )}

      {/* 6 Tabs in 2x3 Grid on mobile (never horizontal scroll) */}
      <div className="grid grid-cols-2 gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-1.5 sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            { id: 'balance', label: 'Balance' },
            { id: 'movimientos', label: `Movimientos (${filteredMovements.length})` },
            { id: 'gastos', label: `Gastos (${expenseEntries.length})` },
            { id: 'proyeccion', label: 'Proyección' },
            { id: 'impuestos', label: 'Impuestos' },
            { id: 'inflacion', label: 'Inflación' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`min-h-[46px] rounded-[12px] px-2 text-xs font-extrabold transition ${
              tab === t.id
                ? 'bg-[#f97316] text-slate-950 shadow-sm'
                : 'bg-[#090b10]/60 text-[#94a3b8] hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: BALANCE */}
      {tab === 'balance' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card className="rounded-[16px] border-emerald-500/30 bg-emerald-500/10 p-4 tabular-nums">
              <p className="text-xs font-semibold text-emerald-300">Entradas</p>
              <p className="mt-1 text-xl font-extrabold text-white">{formatUsdCents(metrics.periodIncomeCents)}</p>
              <p className="mt-0.5 text-[11px] text-emerald-200/80">Cobrado confirmado</p>
            </Card>
            <Card className="rounded-[16px] border-rose-500/30 bg-rose-500/10 p-4 tabular-nums">
              <p className="text-xs font-semibold text-rose-300">Salidas</p>
              <p className="mt-1 text-xl font-extrabold text-white">{formatUsdCents(metrics.periodExpenseCents)}</p>
              <p className="mt-0.5 text-[11px] text-rose-200/80">Gastos pagados</p>
            </Card>
            <Card className="rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 tabular-nums">
              <p className="text-xs font-semibold text-[#94a3b8]">Neto período</p>
              <p className={`mt-1 text-xl font-extrabold ${metrics.periodNetCents >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {formatUsdCents(metrics.periodNetCents)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94a3b8]">Recuperación {metrics.recoveryRatePct}%</p>
            </Card>
            <Card className="rounded-[16px] border-amber-500/30 bg-amber-500/10 p-4 tabular-nums">
              <p className="text-xs font-semibold text-amber-300">Por confirmar</p>
              <p className="mt-1 text-xl font-extrabold text-white">{formatUsdCents(metrics.pendingConfirmCents)}</p>
              <p className="mt-0.5 text-[11px] text-amber-200/80">{metrics.pendingConfirmCount} reporte(s)</p>
            </Card>
          </div>

          {/* Capital vs Recargo vs Mora + Bonos usados */}
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs tabular-nums">
            <h3 className="text-sm font-extrabold text-white">Desglose contable (Capital · Recargo · Mora · Bonos)</h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Capital</p>
                <p className="mt-0.5 text-base font-extrabold text-emerald-300">{formatUsdCents(metrics.capitalCents)}</p>
              </div>
              <div className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Recargo</p>
                <p className="mt-0.5 text-base font-extrabold text-orange-300">{formatUsdCents(metrics.surchargeCents)}</p>
              </div>
              <div className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Mora</p>
                <p className="mt-0.5 text-base font-extrabold text-rose-300">{formatUsdCents(metrics.lateFeeCents)}</p>
              </div>
              <div className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Bonos (descuento)</p>
                <p className="mt-0.5 text-base font-extrabold text-sky-300">{formatUsdCents(metrics.bonusDiscountUsedCents)}</p>
              </div>
            </div>
          </Card>

          {/* Reparto automático Personal / Gimnasio / Reserva */}
          <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-white">Reparto automático sobre caja real</h3>
                <p className="text-xs text-[#94a3b8] tabular-nums">
                  Base: <strong className="text-white">{formatUsdCents(metrics.cashInBoxCents)}</strong>
                  {bcvRate ? ` · Bs. ${((metrics.cashInBoxCents / 100) * bcvRate).toFixed(2)}` : ''}
                </p>
              </div>
              <Badge tone="info">
                {distConfig.personalPercent}/{distConfig.gymPercent}/{distConfig.reservePercent}%
              </Badge>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Personal ({distConfig.personalPercent}%)</p>
                <p className="mt-1 text-base font-extrabold text-white">
                  {formatUsdCents(metrics.distributionOnCash.personalCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Gimnasio ({distConfig.gymPercent}%)</p>
                <p className="mt-1 text-base font-extrabold text-emerald-300">
                  {formatUsdCents(metrics.distributionOnCash.gymCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-[#94a3b8]">Reserva ({distConfig.reservePercent}%)</p>
                <p className="mt-1 text-base font-extrabold text-orange-300">
                  {formatUsdCents(metrics.distributionOnCash.reserveCents)}
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveDistribution} className="grid grid-cols-3 gap-2 pt-2 border-t border-[#1e293b]">
              <Input
                label="Personal %"
                type="number"
                value={String(distConfig.personalPercent)}
                onChange={(e) => onDistConfigChange({ ...distConfig, personalPercent: Number(e.target.value) })}
              />
              <Input
                label="Gimnasio %"
                type="number"
                value={String(distConfig.gymPercent)}
                onChange={(e) => onDistConfigChange({ ...distConfig, gymPercent: Number(e.target.value) })}
              />
              <Input
                label="Reserva %"
                type="number"
                value={String(distConfig.reservePercent)}
                onChange={(e) => onDistConfigChange({ ...distConfig, reservePercent: Number(e.target.value) })}
              />
              <div className="col-span-3">
                <Button type="submit" variant="secondary" loading={savingDist} className="min-h-[48px] w-full rounded-[14px]">
                  Guardar porcentajes de reparto
                </Button>
              </div>
            </form>
          </Card>

          {/* Ingresos por servicio */}
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 tabular-nums">
            <p className="text-xs font-extrabold uppercase tracking-wide text-[#94a3b8]">
              Ingresos del período por servicio
            </p>
            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              {(
                [
                  { key: 'mensualidad', label: 'Mensualidad', color: 'text-emerald-300' },
                  { key: 'semana', label: 'Semana', color: 'text-sky-300' },
                  { key: 'sesion', label: 'Sesión', color: 'text-orange-300' },
                  { key: 'otros', label: 'Otros', color: 'text-slate-200' },
                ] as const
              ).map((svc) => (
                <div key={svc.key} className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                  <p className="text-[#94a3b8]">{svc.label}</p>
                  <p className={`mt-1 text-base font-extrabold ${svc.color}`}>
                    {formatUsdCents(metrics.incomeByServiceCents[svc.key] || 0)}
                  </p>
                </div>
              ))}
            </div>
          </Card>

          {/* Verificar cuadre + Carga histórica */}
          <div className="grid gap-3 sm:grid-cols-2">
            <Button
              type="button"
              variant="primary"
              onClick={handleCheckReconcile}
              className="min-h-[52px] w-full rounded-[16px]"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Verificar cuadre</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleOpenBackfill}
              className="min-h-[52px] w-full rounded-[16px]"
            >
              <History className="h-4 w-4 text-[#f97316]" />
              <span>Carga histórica (vista previa)</span>
            </Button>
          </div>
        </div>
      )}

      {/* TAB 2: MOVIMIENTOS */}
      {tab === 'movimientos' && (
        <div className="space-y-4">
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar cliente, referencia, categoría..."
                className="min-h-[44px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] pl-9 pr-3 text-xs text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Filtrar por origen"
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value)}
                className="min-h-[44px] rounded-[12px] border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
              >
                <option value="todos">Origen: Todos</option>
                {Object.entries(ORIGIN_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filtrar por método"
                value={methodFilter}
                onChange={(e) => setMethodFilter(e.target.value)}
                className="min-h-[44px] rounded-[12px] border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
              >
                <option value="todos">Método: Todos</option>
                {availableMethods.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </Card>

          {groupedByDay.length === 0 ? (
            <EmptyState
              title="Sin movimientos con estos filtros"
              description="Ajusta el período o los filtros para ver los asientos del libro."
              actionLabel="Limpiar filtros"
              onAction={() => {
                setOriginFilter('todos');
                setMethodFilter('todos');
                setSearch('');
              }}
            />
          ) : (
            <div className="space-y-4">
              {groupedByDay.map(([day, entries]) => (
                <div key={day} className="space-y-2">
                  <p className="px-1 text-xs font-extrabold uppercase tracking-wider text-[#94a3b8]">
                    {formatShortDate(day)} · {entries.length} movimiento(s)
                  </p>
                  <div className="space-y-2">
                    {entries.map((entry) => {
                      const cents = entryAmountCents(entry);
                      const orig = inferLedgerOrigin(entry);
                      const isPending = entry.status === 'por_confirmar';
                      const isOut = entry.kind === 'gasto' || (entry.kind === 'reverso' && entry.reversedKind !== 'gasto');
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => {
                            setSelectedEntry(entry);
                            setReverseReason('');
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4 text-left text-xs transition hover:border-[#f97316]"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-extrabold text-white">{entry.category}</span>
                              <Badge tone={isPending ? 'warning' : isOut ? 'danger' : 'success'}>
                                {isPending ? 'Por confirmar' : ORIGIN_LABELS[orig]}
                              </Badge>
                            </div>
                            <p className="truncate text-[11px] text-[#94a3b8]">{entry.description}</p>
                            {entry.method && <p className="text-[10px] text-slate-500">{entry.method}</p>}
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <p
                              className={`text-sm font-extrabold ${
                                isPending ? 'text-amber-300' : isOut ? 'text-rose-400' : 'text-emerald-400'
                              }`}
                            >
                              {isOut ? '-' : '+'}
                              {formatUsdCents(cents)}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: GASTOS */}
      {tab === 'gastos' && (
        <div className="space-y-4">
          <Button
            type="button"
            variant="primary"
            onClick={() => setExpenseOpen(true)}
            className="min-h-[52px] w-full rounded-[16px]"
          >
            <Plus className="h-5 w-5" />
            <span>+ Registrar gasto</span>
          </Button>

          {expenseEntries.length === 0 ? (
            <EmptyState
              title="Sin gastos registrados"
              description="Registra tus gastos de alquiler, servicios o mantenimiento para mantener la caja exacta."
              actionLabel="+ Registrar gasto"
              onAction={() => setExpenseOpen(true)}
            />
          ) : (
            <div className="space-y-2.5">
              {expenseEntries.slice(0, 30).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setSelectedEntry(g);
                    setReverseReason('');
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4 text-left text-xs transition hover:border-rose-400"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-extrabold text-white">{g.category}</p>
                      {g.recurringMonthly && <Badge tone="info">Mensual</Badge>}
                    </div>
                    <p className="truncate text-[11px] text-[#94a3b8]">
                      {formatShortDate(g.date)} · {g.method || 'Efectivo USD'} · {g.description}
                    </p>
                  </div>
                  <strong className="shrink-0 text-sm text-rose-400 tabular-nums">
                    -{formatUsdCents(entryAmountCents(g))}
                  </strong>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: PROYECCIÓN 30 / 60 / 90 DÍAS */}
      {tab === 'proyeccion' && (
        <div className="space-y-4">
          <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-white">Proyección de flujo 30 · 60 · 90 días</h3>
                <p className="text-xs text-[#94a3b8]">Línea sólida: saldo real hoy · Línea punteada: estimado</p>
              </div>
              <Badge tone="info">Automático</Badge>
            </div>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={projectionChartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                  <YAxis stroke="#94a3b8" fontSize={11} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#090b10', borderColor: '#334155', borderRadius: 12, fontSize: 12 }}
                  />
                  <Line type="monotone" dataKey="real" name="Real (USD)" stroke="#10b981" strokeWidth={3} dot={{ r: 5 }} />
                  <Line
                    type="monotone"
                    dataKey="estimado"
                    name="Estimado (USD)"
                    stroke="#f97316"
                    strokeWidth={2.5}
                    strokeDasharray="6 4"
                    dot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <div className="grid gap-3 sm:grid-cols-3">
            {metrics.projection.slice(1).map((p) => (
              <Card key={p.label} className="space-y-1.5 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs tabular-nums">
                <p className="font-extrabold text-[#f97316]">{p.label}</p>
                <p className="text-xl font-extrabold text-white">{formatUsdCents(p.estimatedCents)}</p>
                <p className="text-[11px] text-emerald-300">+ Cobros programados: {formatUsdCents(p.scheduledInflowCents)}</p>
                <p className="text-[11px] text-rose-300">- Gastos estimados: {formatUsdCents(p.estimatedExpenseCents)}</p>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: IMPUESTOS (FISCAL) */}
      {tab === 'impuestos' && <OwnerFiscalTab />}

      {/* TAB 6: INFLACIÓN */}
      {tab === 'inflacion' && <OwnerInflationTab />}

      {/* BottomSheet: Detalle de movimiento y Reversar */}
      <BottomSheet
        open={selectedEntry !== null}
        onClose={() => setSelectedEntry(null)}
        title="Detalle del movimiento"
      >
        {selectedEntry && (
          <div className="space-y-4 text-xs">
            <div className="space-y-2 rounded-[16px] border border-[#1e293b] bg-[#090b10] p-4 tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">ID operación</span>
                <strong className="text-white">{selectedEntry.id}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Origen / Estado</span>
                <strong className="text-white">
                  {ORIGIN_LABELS[inferLedgerOrigin(selectedEntry)]} · {selectedEntry.status}
                </strong>
              </div>
              {selectedEntry.customerName && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Cliente</span>
                  <strong className="text-white">{selectedEntry.customerName}</strong>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Método</span>
                <strong className="text-white">{selectedEntry.method || '—'}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Fecha</span>
                <strong className="text-white">{formatShortDate(selectedEntry.date || selectedEntry.createdAt)}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Monto USD</span>
                <strong className="text-base text-[#f97316]">{formatUsdCents(entryAmountCents(selectedEntry))}</strong>
              </div>
              {selectedEntry.bcvRate && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Tasa BCV</span>
                  <strong className="text-white">Bs. {selectedEntry.bcvRate.toFixed(4)}</strong>
                </div>
              )}
              <div className="border-t border-[#1e293b] pt-2">
                <p className="text-[#94a3b8]">Descripción</p>
                <p className="mt-0.5 text-white">{selectedEntry.description}</p>
              </div>
            </div>

            {selectedEntry.receiptImageDataUrl && (
              <img
                src={selectedEntry.receiptImageDataUrl}
                alt="Comprobante"
                className="max-h-52 w-full rounded-[16px] border border-[#1e293b] bg-[#090b10] object-contain"
              />
            )}

            {selectedEntry.status === 'pagado' && selectedEntry.kind !== 'reverso' && (
              <div className="space-y-3 rounded-[16px] border border-rose-500/35 bg-rose-500/10 p-4">
                <p className="font-bold text-rose-200">
                  Corrección inmutable: este asiento no se borra ni edita. Puedes crear un reverso contable.
                </p>
                <Input
                  label="Motivo del reverso (obligatorio, mín. 6 caracteres)"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  placeholder="Ej. Monto duplicado o referencia devuelta por el banco"
                />
                <Button
                  type="button"
                  variant="danger"
                  loading={reversing}
                  onClick={handleReverseEntry}
                  className="min-h-[48px] w-full rounded-[14px]"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Reversar movimiento</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      {/* BottomSheet: + Registrar gasto */}
      <BottomSheet open={expenseOpen} onClose={() => setExpenseOpen(false)} title="Registrar gasto">
        <form onSubmit={handleSaveExpense} className="space-y-4">
          <MoneyInput label="Monto del gasto (USD) *" value={expAmount} onChange={setExpAmount} placeholder="5.00" />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">Categoría *</label>
              <select
                value={expCategory}
                onChange={(e) => setExpCategory(e.target.value)}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">Método de pago *</label>
              <select
                value={expMethod}
                onChange={(e) => setExpMethod(e.target.value)}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <Input label="Fecha *" type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} />
          <Input
            label="Descripción"
            value={expDesc}
            onChange={(e) => setExpDesc(e.target.value)}
            placeholder="Ej. Pago de servicio eléctrico o artículos de limpieza"
          />

          <div className="space-y-2 rounded-[14px] border border-[#1e293b] bg-[#090b10] p-3">
            <p className="text-xs font-semibold text-[#94a3b8]">
              {expReceipt ? 'Comprobante adjunto listo' : 'Comprobante (opcional)'}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#334155] bg-[#0f172a] text-xs font-bold text-white">
                <Upload className="h-4 w-4 text-[#f97316]" />
                <span>Subir</span>
                <input type="file" accept="image/*" onChange={handleExpenseFile} className="hidden" />
              </label>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#334155] bg-[#0f172a] text-xs font-bold text-white">
                <Camera className="h-4 w-4 text-[#f97316]" />
                <span>Foto</span>
                <input type="file" accept="image/*" capture="environment" onChange={handleExpenseFile} className="hidden" />
              </label>
            </div>
          </div>

          <div className="space-y-2 rounded-[14px] border border-[#1e293b] bg-[#090b10] p-3.5 text-xs">
            <label className="flex cursor-pointer items-center justify-between">
              <div>
                <p className="font-bold text-white">Con factura fiscal</p>
                <p className="text-[11px] text-[#94a3b8]">Clasifica este gasto en el libro de Impuestos</p>
              </div>
              <input
                type="checkbox"
                checked={expHasInvoice}
                onChange={(e) => setExpHasInvoice(e.target.checked)}
                className="h-5 w-5 accent-[#f97316]"
              />
            </label>
            {expHasInvoice && (
              <Input
                label="N° de factura (opcional)"
                placeholder="Ej. 0001-0004521"
                value={expInvoiceNumber}
                onChange={(e) => setExpInvoiceNumber(e.target.value)}
              />
            )}
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-[14px] border border-[#1e293b] bg-[#090b10] p-3.5 text-xs">
            <div>
              <p className="font-bold text-white">Repetir cada mes</p>
              <p className="text-[11px] text-[#94a3b8]">Se generará automáticamente cada mes en esta fecha</p>
            </div>
            <input
              type="checkbox"
              checked={expRecurring}
              onChange={(e) => setExpRecurring(e.target.checked)}
              className="h-5 w-5 accent-[#f97316]"
            />
          </label>

          <Button type="submit" variant="primary" loading={savingExp} className="min-h-[52px] w-full rounded-[16px]">
            Guardar gasto
          </Button>
        </form>
      </BottomSheet>

      {/* Modal: Verificar cuadre */}
      <Modal open={reconcileOpen} onClose={() => setReconcileOpen(false)} title="Verificación de cuadre contable">
        {reconcileLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#94a3b8]">
            <RefreshCw className="h-4 w-4 animate-spin text-[#f97316]" />
            <span>Comparando libro, pagos y deudas...</span>
          </div>
        ) : reconcileResult ? (
          <div className="space-y-4 text-xs">
            {reconcileResult.balanced ? (
              <div className="flex items-center gap-3 rounded-[16px] border border-emerald-500/40 bg-emerald-500/10 p-4 text-emerald-200">
                <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-400" />
                <div>
                  <p className="text-sm font-extrabold">¡Todo cuadrado al centavo!</p>
                  <p className="mt-0.5 text-[11px]">No se encontraron diferencias entre el libro, pagos aprobados y deudas.</p>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-200">
                  <AlertTriangle className="h-5 w-5 shrink-0" />
                  <span>Se encontraron {reconcileResult.differenceCount} diferencia(s). Nada se modificó sin tu permiso.</span>
                </div>
                <div className="max-h-64 space-y-2 overflow-y-auto">
                  {reconcileResult.differences.map((d, idx) => (
                    <div key={idx} className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                      <p className="font-bold text-white">{d.title}</p>
                      <p className="mt-0.5 text-[#94a3b8]">{d.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <Button variant="secondary" onClick={() => setReconcileOpen(false)} className="w-full">
              Cerrar
            </Button>
          </div>
        ) : null}
      </Modal>

      {/* Modal: Carga histórica (Preview -> Apply) */}
      <Modal open={backfillOpen} onClose={() => setBackfillOpen(false)} title="Carga histórica al libro único">
        {backfillLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#94a3b8]">
            <RefreshCw className="h-4 w-4 animate-spin text-[#f97316]" />
            <span>Analizando pagos y ventas pasadas...</span>
          </div>
        ) : backfillPreview ? (
          <div className="space-y-4 text-xs">
            {backfillPreview.missingCount === 0 ? (
              <div className="rounded-[16px] border border-emerald-500/40 bg-emerald-500/10 p-4 text-emerald-200">
                <p className="text-sm font-extrabold">Historial 100% al día</p>
                <p className="mt-0.5">No faltan pagos ni ventas pasadas por incorporar al libro.</p>
              </div>
            ) : (
              <>
                <div className="rounded-[16px] border border-amber-500/35 bg-amber-500/10 p-3.5 text-amber-200">
                  <p className="font-bold">
                    Faltan {backfillPreview.missingCount} movimiento(s) por {formatUsdCents(backfillPreview.totalMissingUsdCents)}.
                  </p>
                  <p className="mt-0.5 text-[11px]">
                    Vista previa (aún no se ha escrito nada). Al confirmar se guardarán con ID único sin duplicar.
                  </p>
                </div>
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {backfillPreview.items.slice(0, 30).map((it) => (
                    <div key={it.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-white">{it.description}</p>
                        <p className="text-[11px] text-[#94a3b8]">{formatShortDate(it.date)} · {it.origin}</p>
                      </div>
                      <strong className="shrink-0 text-emerald-300 tabular-nums">{formatUsdCents(it.amountUsdCents)}</strong>
                    </div>
                  ))}
                </div>
                <Button
                  variant="primary"
                  loading={backfillApplying}
                  onClick={handleApplyBackfill}
                  className="min-h-[48px] w-full rounded-[14px]"
                >
                  Confirmar e incorporar ({backfillPreview.missingCount})
                </Button>
              </>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
};
