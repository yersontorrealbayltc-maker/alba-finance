import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  History,
  Printer,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Skeleton } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';
import { albaCreditApi, type ClientActivityItemDto } from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import type { ServiceModality } from '../../../shared/albaCredit/types';

type CategoryFilter = 'all' | 'cuota' | 'contado' | 'credito' | 'ajuste';

const MONTH_NAMES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function formatMonthKeyEs(monthKey: string): string {
  const [y, m] = String(monthKey || '').split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return monthKey || 'Mes actual';
  return `${MONTH_NAMES_ES[m - 1]} ${y}`;
}

interface Props {
  customerName: string;
  customerEmail?: string;
  refreshSignal?: string | number;
  hasExtensionEligible?: boolean;
  onOpenExtension?: () => void;
  onPayInstallment?: (installmentId: string) => void;
  onReReportContado?: (service?: ServiceModality | null, period?: string | null) => void;
  onReReportCuota?: (installmentId?: string | null) => void;
}

const CATEGORY_CHIPS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'cuota', label: 'Cuotas' },
  { id: 'contado', label: 'Contado' },
  { id: 'credito', label: 'Créditos' },
  { id: 'ajuste', label: 'Ajustes' },
];

function getStatusBadgeTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'CONFIRMED' || status === 'PARTIAL' || status === 'pagado' || status === 'APLICADO') return 'success';
  if (status === 'PENDING' || status === 'en_revision' || status === 'pendiente') return 'warning';
  if (status === 'REJECTED' || status === 'vencida' || status === 'cancelado') return 'danger';
  if (status === 'activo') return 'info';
  return 'neutral';
}

export const ClientActivityTab: React.FC<Props> = ({
  customerName,
  customerEmail,
  refreshSignal,
  hasExtensionEligible,
  onOpenExtension,
  onPayInstallment,
  onReReportContado,
  onReReportCuota,
}) => {
  const toast = useToast();

  // Main view (current Caracas month) vs History view
  const [mode, setMode] = useState<'current' | 'history'>('current');

  // Main view state
  const [mainCategory, setMainCategory] = useState<CategoryFilter>('all');
  const [mainPage, setMainPage] = useState(1);
  const [mainLoading, setMainLoading] = useState(true);
  const [mainError, setMainError] = useState<string | null>(null);
  const [summaryData, setSummaryData] = useState<Awaited<ReturnType<typeof albaCreditApi.getActivitySummary>> | null>(
    null
  );

  // History state
  const [monthsLoading, setMonthsLoading] = useState(false);
  const [monthsError, setMonthsError] = useState<string | null>(null);
  const [monthsData, setMonthsData] = useState<Awaited<ReturnType<typeof albaCreditApi.getActivityMonths>> | null>(
    null
  );

  // History drill-down / global search & range
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [histCategory, setHistCategory] = useState<CategoryFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [histPage, setHistPage] = useState(1);
  const [histItemsLoading, setHistItemsLoading] = useState(false);
  const [histItemsError, setHistItemsError] = useState<string | null>(null);
  const [histItemsData, setHistItemsData] = useState<
    Awaited<ReturnType<typeof albaCreditApi.getActivityItems>> | null
  >(null);

  // Detail & Receipt BottomSheet
  const [detailItem, setDetailItem] = useState<ClientActivityItemDto | null>(null);
  const [exporting, setExporting] = useState(false);

  const loadSummary = useCallback(async () => {
    setMainLoading(true);
    setMainError(null);
    try {
      const res = await albaCreditApi.getActivitySummary({
        category: mainCategory,
        page: mainPage,
        pageSize: 20,
      });
      setSummaryData(res);
    } catch (err) {
      setMainError(err instanceof Error ? err.message : 'No se pudo cargar tu actividad.');
    } finally {
      setMainLoading(false);
    }
  }, [mainCategory, mainPage]);

  useEffect(() => {
    if (mode === 'current') {
      loadSummary();
    }
  }, [mode, loadSummary, refreshSignal]);

  const loadMonths = useCallback(async () => {
    setMonthsLoading(true);
    setMonthsError(null);
    try {
      const res = await albaCreditApi.getActivityMonths();
      setMonthsData(res);
    } catch (err) {
      setMonthsError(err instanceof Error ? err.message : 'No se pudo cargar el historial.');
    } finally {
      setMonthsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'history') {
      loadMonths();
    }
  }, [mode, loadMonths, refreshSignal]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setHistPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const isHistoryQueryActive = Boolean(selectedMonth || debouncedSearch || rangeFrom || rangeTo);

  const loadHistoryItems = useCallback(async () => {
    if (mode !== 'history' || !isHistoryQueryActive) return;
    setHistItemsLoading(true);
    setHistItemsError(null);
    try {
      const res = await albaCreditApi.getActivityItems({
        month: selectedMonth || undefined,
        from: rangeFrom || undefined,
        to: rangeTo || undefined,
        category: histCategory,
        q: debouncedSearch || undefined,
        page: histPage,
        pageSize: 20,
      });
      setHistItemsData(res);
    } catch (err) {
      setHistItemsError(err instanceof Error ? err.message : 'No se pudieron cargar los movimientos.');
    } finally {
      setHistItemsLoading(false);
    }
  }, [mode, isHistoryQueryActive, selectedMonth, rangeFrom, rangeTo, histCategory, debouncedSearch, histPage]);

  useEffect(() => {
    loadHistoryItems();
  }, [loadHistoryItems]);

  const handleDownloadStatement = async (format: 'csv' | 'pdf', scope: { month?: string; from?: string; to?: string; category?: CategoryFilter; q?: string; label: string }) => {
    setExporting(true);
    try {
      const res = await albaCreditApi.getActivityItems({
        month: scope.month,
        from: scope.from,
        to: scope.to,
        category: scope.category || 'all',
        q: scope.q,
        exportAll: true,
      });
      const rows = res.items;
      if (rows.length === 0) {
        toast.info('Sin movimientos', 'No hay movimientos en este período para descargar.');
        return;
      }

      if (format === 'csv') {
        const headers = ['Fecha (Caracas)', 'Tipo', 'Concepto', 'Referencia', 'Banco', 'Monto USD', 'Monto Bs', 'Tasa BCV', 'Estado'];
        const csvLines = [
          headers.join(','),
          ...rows.map((r) =>
            [
              r.caracasDate,
              r.kind,
              `"${String(r.title || '').replace(/"/g, '""')}"`,
              `"${String(r.referenceNumber || '').replace(/"/g, '""')}"`,
              `"${String(r.originBank || '').replace(/"/g, '""')}"`,
              (r.amountUsdCents / 100).toFixed(2),
              r.amountVesCents > 0 ? (r.amountVesCents / 100).toFixed(2) : '',
              r.appliedBcvRate ? r.appliedBcvRate.toFixed(4) : '',
              `"${r.statusLabel}"`,
            ].join(',')
          ),
        ];
        const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `estado-cuenta-alba-${scope.month || scope.from || 'historial'}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success('Estado de cuenta CSV descargado');
      } else {
        const w = window.open('', '_blank', 'width=820,height=900');
        if (!w) {
          toast.error('Ventana bloqueada', 'Permite ventanas emergentes para descargar el PDF.');
          return;
        }
        const rowsHtml = rows
          .map(
            (r) => `
            <tr>
              <td>${r.caracasDate}</td>
              <td>${r.title}<br/><small style="color:#64748b">${r.subtitle}</small></td>
              <td>${r.referenceNumber || '—'}</td>
              <td style="text-align:right;font-weight:700">${r.amountUsdCents > 0 ? formatUsdCents(r.amountUsdCents) : '—'}</td>
              <td>${r.statusLabel}</td>
            </tr>`
          )
          .join('');
        w.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Estado de cuenta · Alba Fitness</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; padding: 24px; }
    h1 { margin: 0 0 4px; font-size: 20px; }
    p { margin: 0 0 12px; color: #475569; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 12px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px; text-align: left; }
    th { background: #f8fafc; font-weight: 700; }
    .summary { margin-top: 12px; padding: 12px; background: #fff7ed; border: 1px solid #fdba74; border-radius: 10px; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Alba Fitness · Estado de cuenta</h1>
  <p>Cliente: <strong>${customerName}</strong>${customerEmail ? ` (${customerEmail})` : ''} · Período: <strong>${scope.label}</strong></p>
  <div class="summary">
    Total pagado confirmado: <strong>${formatUsdCents(res.totalPaidUsdCents)}</strong> · Movimientos: <strong>${rows.length}</strong> · Fecha servidor (Caracas): ${res.serverTodayCaracas}
  </div>
  <table>
    <thead><tr><th>Fecha</th><th>Concepto</th><th>Referencia</th><th style="text-align:right">Monto</th><th>Estado</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <script>window.onload = () => window.print();</script>
</body>
</html>`);
        w.document.close();
      }
    } catch (err) {
      toast.error('Error al exportar', err instanceof Error ? err.message : '');
    } finally {
      setExporting(false);
    }
  };

  const handlePrintSingleReceipt = (it: ClientActivityItemDto) => {
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) {
      toast.error('Ventana bloqueada', 'Permite ventanas emergentes para abrir el recibo.');
      return;
    }
    w.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Recibo ${it.referenceNumber || it.id} · Alba Fitness</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; padding: 20px; max-width: 420px; margin: auto; }
    .box { border: 1px solid #cbd5e1; border-radius: 14px; padding: 18px; }
    .row { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px dashed #e2e8f0; font-size: 13px; }
    .row:last-child { border-bottom: none; }
    h1 { font-size: 18px; margin: 0 0 6px; }
    .amt { font-size: 24px; font-weight: 800; color: #ea580c; margin: 10px 0; }
  </style>
</head>
<body>
  <div class="box">
    <h1>Alba Fitness · Comprobante</h1>
    <div class="amt">${it.amountUsdCents > 0 ? formatUsdCents(it.amountUsdCents) : it.statusLabel}</div>
    <div class="row"><span>Cliente</span><strong>${customerName}</strong></div>
    <div class="row"><span>Concepto</span><strong>${it.title}</strong></div>
    <div class="row"><span>Fecha (Caracas)</span><strong>${it.caracasDate}</strong></div>
    <div class="row"><span>Referencia</span><strong>${it.referenceNumber || it.id}</strong></div>
    <div class="row"><span>Banco / Origen</span><strong>${it.originBank || '—'}</strong></div>
    ${it.amountVesCents > 0 ? `<div class="row"><span>Monto Bs</span><strong>${formatVesCents(it.amountVesCents)}</strong></div>` : ''}
    ${it.appliedBcvRate ? `<div class="row"><span>Tasa BCV</span><strong>Bs. ${it.appliedBcvRate.toFixed(4)}</strong></div>` : ''}
    <div class="row"><span>Estado</span><strong>${it.statusLabel}</strong></div>
  </div>
  <script>window.onload = () => window.print();</script>
</body>
</html>`);
    w.document.close();
  };

  const renderActivityRow = (it: ClientActivityItemDto) => (
    <button
      key={it.id}
      type="button"
      onClick={() => setDetailItem(it)}
      className="flex w-full items-center justify-between gap-2.5 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-left text-xs transition-colors duration-[250ms] hover:border-[#f97316]/60"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="truncate font-bold text-white">{it.title}</p>
          {it.kind === 'contado' && <Badge tone="info">Contado</Badge>}
        </div>
        <p className="truncate text-[11px] text-[#94a3b8]">
          {formatShortDate(it.caracasDate)} · {it.subtitle}
        </p>
        {it.status === 'REJECTED' && it.rejectionReason && (
          <p className="mt-1 truncate text-[11px] font-semibold text-rose-300">
            Motivo: {it.rejectionReason}
          </p>
        )}
      </div>
      <div className="shrink-0 text-right tabular-nums">
        <p className="font-extrabold text-white">
          {it.amountUsdCents > 0 ? formatUsdCents(it.amountUsdCents) : 'Ajuste'}
        </p>
        <Badge tone={getStatusBadgeTone(it.status)} className="mt-1">
          {it.statusLabel}
        </Badge>
      </div>
    </button>
  );

  // =========================================================================
  // RENDER: HISTORY VIEW
  // =========================================================================
  if (mode === 'history') {
    const activePeriodLabel = selectedMonth
      ? formatMonthKeyEs(selectedMonth)
      : rangeFrom || rangeTo
        ? `${rangeFrom || 'Inicio'} a ${rangeTo || 'Hoy'}`
        : debouncedSearch
          ? `Búsqueda "${debouncedSearch}"`
          : 'Historial';

    return (
      <div className="animate-alba-tab space-y-4">
        <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (selectedMonth) {
                    setSelectedMonth(null);
                    setHistPage(1);
                  } else {
                    setMode('current');
                  }
                }}
                aria-label="Volver"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#1e293b] bg-[#090b10] text-white transition-colors duration-[250ms] hover:border-[#f97316]"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <div>
                <h2 className="text-base font-extrabold text-white">
                  {selectedMonth ? formatMonthKeyEs(selectedMonth) : 'Historial'}
                </h2>
                <p className="text-[11px] text-[#94a3b8]">
                  {selectedMonth ? 'Movimientos del mes' : 'Todos tus años y meses'}
                </p>
              </div>
            </div>
            {isHistoryQueryActive && (
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={exporting}
                  onClick={() =>
                    handleDownloadStatement('pdf', {
                      month: selectedMonth || undefined,
                      from: rangeFrom || undefined,
                      to: rangeTo || undefined,
                      category: histCategory,
                      q: debouncedSearch || undefined,
                      label: activePeriodLabel,
                    })
                  }
                >
                  <FileText className="h-3.5 w-3.5" />
                  PDF
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={exporting}
                  onClick={() =>
                    handleDownloadStatement('csv', {
                      month: selectedMonth || undefined,
                      from: rangeFrom || undefined,
                      to: rangeTo || undefined,
                      category: histCategory,
                      q: debouncedSearch || undefined,
                      label: activePeriodLabel,
                    })
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  CSV
                </Button>
              </div>
            )}
          </div>

          {/* Global search + Date range across all history */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Buscar por referencia, servicio o monto..."
                className="h-11 w-full rounded-xl border border-[#1e293b] bg-[#090b10] pl-9 pr-3 text-xs text-white placeholder:text-[#94a3b8] focus:border-[#f97316] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-[10px] font-bold text-[#94a3b8]">
                Desde
                <input
                  type="date"
                  value={rangeFrom}
                  onChange={(e) => {
                    setRangeFrom(e.target.value);
                    setSelectedMonth(null);
                    setHistPage(1);
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#1e293b] bg-[#090b10] px-2.5 text-xs text-white"
                />
              </label>
              <label className="block text-[10px] font-bold text-[#94a3b8]">
                Hasta
                <input
                  type="date"
                  value={rangeTo}
                  onChange={(e) => {
                    setRangeTo(e.target.value);
                    setSelectedMonth(null);
                    setHistPage(1);
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#1e293b] bg-[#090b10] px-2.5 text-xs text-white"
                />
              </label>
            </div>
            {(rangeFrom || rangeTo || searchInput) && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedSearch('');
                  setRangeFrom('');
                  setRangeTo('');
                  setHistPage(1);
                }}
                className="text-[11px] font-bold text-[#f97316] underline"
              >
                Limpiar búsqueda y fechas
              </button>
            )}
          </div>

          {/* Drill-down / search results (20 per page) */}
          {isHistoryQueryActive ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                {CATEGORY_CHIPS.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      setHistCategory(ch.id);
                      setHistPage(1);
                    }}
                    className={`min-h-[36px] rounded-xl border px-2 text-[11px] font-bold transition-colors duration-[250ms] ${
                      histCategory === ch.id
                        ? 'border-[#f97316] bg-[#f97316] text-slate-950'
                        : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>

              {histItemsError ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-rose-200">
                  <span>{histItemsError}</span>
                  <Button size="sm" variant="ghost" onClick={loadHistoryItems}>
                    Reintentar
                  </Button>
                </div>
              ) : histItemsLoading ? (
                <div className="space-y-2">
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-[68px] rounded-2xl" />
                  ))}
                </div>
              ) : !histItemsData || histItemsData.items.length === 0 ? (
                <EmptyState
                  title="Sin movimientos encontrados"
                  description="No encontramos movimientos con esa búsqueda o filtro."
                />
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-[11px] text-[#94a3b8] tabular-nums">
                    <span>{histItemsData.total} movimiento(s)</span>
                    <span>
                      Pagado: <strong className="text-emerald-400">{formatUsdCents(histItemsData.totalPaidUsdCents)}</strong>
                    </span>
                  </div>
                  {histItemsData.items.map(renderActivityRow)}
                  {histItemsData.totalPages > 1 && (
                    <div className="flex items-center justify-between pt-2 text-[11px] text-[#94a3b8] tabular-nums">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={histItemsData.page <= 1}
                        onClick={() => setHistPage((p) => Math.max(1, p - 1))}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Anterior
                      </Button>
                      <span>
                        Pág. {histItemsData.page} / {histItemsData.totalPages}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={histItemsData.page >= histItemsData.totalPages}
                        onClick={() => setHistPage((p) => Math.min(histItemsData.totalPages, p + 1))}
                      >
                        Siguiente
                        <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : monthsError ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-rose-200">
              <span>{monthsError}</span>
              <Button size="sm" variant="ghost" onClick={loadMonths}>
                Reintentar
              </Button>
            </div>
          ) : monthsLoading ? (
            <div className="space-y-2.5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-[64px] rounded-2xl" />
              ))}
            </div>
          ) : !monthsData || monthsData.years.length === 0 ? (
            <EmptyState
              title="Sin historial todavía"
              description="Cuando registres pagos o planes aparecerán organizados por año y mes."
            />
          ) : (
            <div className="space-y-4">
              {monthsData.years.map((yr) => (
                <div key={yr.year} className="space-y-2">
                  <div className="flex items-center justify-between px-1 text-xs">
                    <span className="font-extrabold text-white">{yr.year}</span>
                    <span className="text-[11px] text-[#94a3b8] tabular-nums">
                      {yr.totalCount} mov. · {formatUsdCents(yr.totalPaidUsdCents)}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {yr.months.map((m) => (
                      <button
                        key={m.monthKey}
                        type="button"
                        onClick={() => {
                          setSelectedMonth(m.monthKey);
                          setHistCategory('all');
                          setHistPage(1);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] px-4 py-3 text-left transition-colors duration-[250ms] hover:border-[#f97316]/60"
                      >
                        <div>
                          <p className="text-sm font-extrabold text-white">{formatMonthKeyEs(m.monthKey)}</p>
                          <p className="text-[11px] text-[#94a3b8]">
                            {m.count} movimiento{m.count === 1 ? '' : 's'}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 tabular-nums">
                          <div className="text-right">
                            <p className="text-sm font-extrabold text-emerald-400">
                              {formatUsdCents(m.totalPaidUsdCents)}
                            </p>
                            <p className="text-[10px] text-[#94a3b8]">Total pagado</p>
                          </div>
                          <ChevronRight className="h-4 w-4 text-[#94a3b8]" />
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {renderDetailSheet()}
      </div>
    );
  }

  // =========================================================================
  // RENDER: DETAIL & RECEIPT SHEET (shared between Current & History)
  // =========================================================================
  function renderDetailSheet() {
    return (
      <BottomSheet
        open={Boolean(detailItem)}
        onClose={() => setDetailItem(null)}
        title="Detalle del movimiento"
      >
        {detailItem && (
          <div className="space-y-4 text-xs">
            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94a3b8]">Concepto</span>
                <strong className="text-right text-white">{detailItem.title}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94a3b8]">Fecha (Caracas)</span>
                <strong className="text-white">{formatShortDate(detailItem.caracasDate)}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94a3b8]">Referencia</span>
                <strong className="text-[#f97316]">{detailItem.referenceNumber || detailItem.id}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94a3b8]">Banco / Origen</span>
                <strong className="text-white">{detailItem.originBank || '—'}</strong>
              </div>
              {detailItem.amountUsdCents > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94a3b8]">Monto USD</span>
                  <strong className="text-sm font-extrabold text-white">
                    {formatUsdCents(detailItem.amountUsdCents)}
                  </strong>
                </div>
              )}
              {detailItem.amountVesCents > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94a3b8]">Monto Bs</span>
                  <strong className="text-white">{formatVesCents(detailItem.amountVesCents)}</strong>
                </div>
              )}
              {detailItem.appliedBcvRate && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94a3b8]">Tasa BCV</span>
                  <strong className="text-[#94a3b8]">Bs. {detailItem.appliedBcvRate.toFixed(4)}</strong>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94a3b8]">Estado</span>
                <Badge tone={getStatusBadgeTone(detailItem.status)}>{detailItem.statusLabel}</Badge>
              </div>
              {detailItem.rejectionReason && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200">
                  Motivo: {detailItem.rejectionReason}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button variant="secondary" onClick={() => handlePrintSingleReceipt(detailItem)}>
                <Printer className="h-4 w-4" />
                Ver / imprimir recibo
              </Button>
              {detailItem.status === 'REJECTED' && detailItem.sourceType === 'payment_report' && (
                <Button
                  variant="primary"
                  onClick={() => {
                    const target = detailItem;
                    setDetailItem(null);
                    if (target.paymentKind === 'contado') {
                      onReReportContado?.(target.serviceModality, target.servicePeriodKey);
                    } else {
                      onReReportCuota?.(target.installmentId);
                    }
                  }}
                >
                  Reportar de nuevo
                </Button>
              )}
            </div>
          </div>
        )}
      </BottomSheet>
    );
  }

  // =========================================================================
  // RENDER: MAIN VIEW (CURRENT SERVER CARACAS MONTH + CROSS-MONTH PENDIENTES)
  // =========================================================================
  const currentMonthLabel = summaryData ? formatMonthKeyEs(summaryData.currentMonth) : 'Mes actual';

  return (
    <div className="animate-alba-tab space-y-4">
      {/* Header + Historial button top-right */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-white">Actividad</h2>
          <p className="text-[11px] text-[#94a3b8]">{currentMonthLabel}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setSelectedMonth(null);
              setMode('history');
            }}
          >
            <History className="h-3.5 w-3.5" />
            Historial
          </Button>
          <button
            type="button"
            onClick={loadSummary}
            aria-label="Actualizar actividad"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#1e293b] bg-[#0f172a] text-[#94a3b8] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${mainLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 1. PENDIENTES (always on top, even if from a previous month!) */}
      {summaryData && summaryData.pendingItems.length > 0 && (
        <Card className="space-y-2.5 rounded-[16px] border-amber-500/40 bg-[#0f172a] p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-amber-200">
              <AlertCircle className="h-4 w-4 text-amber-400" />
              Pendientes ({summaryData.pendingItems.length})
            </h3>
            <span className="text-[10px] font-bold uppercase text-[#94a3b8]">Abiertos</span>
          </div>
          <div className="space-y-2">
            {summaryData.pendingItems.map((p) => (
              <div
                key={p.id}
                onClick={() => {
                  if (p.item) setDetailItem(p.item);
                }}
                className={`flex items-center justify-between gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 text-xs ${
                  p.item ? 'cursor-pointer hover:border-amber-400/50' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-white">{p.title}</p>
                  <p className="truncate text-[11px] text-[#94a3b8]">
                    {p.subtitle}
                    {p.monthKey !== summaryData.currentMonth ? ` · ${formatMonthKeyEs(p.monthKey)}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2 tabular-nums">
                  <div className="text-right">
                    {p.amountUsdCents > 0 && (
                      <p className="font-extrabold text-white">{formatUsdCents(p.amountUsdCents)}</p>
                    )}
                    <Badge tone={p.tone}>{p.statusLabel}</Badge>
                  </div>
                  {(p.pendingType === 'cuota_vencida' || p.pendingType === 'cuota_pendiente') &&
                    p.installmentId &&
                    onPayInstallment && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPayInstallment(p.installmentId!);
                        }}
                      >
                        Pagar
                      </Button>
                    )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 2. CURRENT MONTH MOVEMENTS (America/Caracas server clock, 20/page) */}
      <Card className="space-y-3.5 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-white">
              <Clock className="h-4 w-4 text-[#f97316]" />
              {currentMonthLabel}
            </h3>
            {summaryData && (
              <p className="text-[11px] text-[#94a3b8] tabular-nums">
                Pagado este mes: <strong className="text-emerald-400">{formatUsdCents(summaryData.monthTotalPaidUsdCents)}</strong>
              </p>
            )}
          </div>
          {summaryData && summaryData.monthTotalCount > 0 && (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                loading={exporting}
                onClick={() =>
                  handleDownloadStatement('pdf', {
                    month: summaryData.currentMonth,
                    category: mainCategory,
                    label: currentMonthLabel,
                  })
                }
              >
                <FileText className="h-3.5 w-3.5" />
                PDF
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={exporting}
                onClick={() =>
                  handleDownloadStatement('csv', {
                    month: summaryData.currentMonth,
                    category: mainCategory,
                    label: currentMonthLabel,
                  })
                }
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </Button>
            </div>
          )}
        </div>

        {/* Category chips */}
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
          {CATEGORY_CHIPS.map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => {
                setMainCategory(ch.id);
                setMainPage(1);
              }}
              className={`min-h-[36px] rounded-xl border px-2 text-[11px] font-bold transition-colors duration-[250ms] ${
                mainCategory === ch.id
                  ? 'border-[#f97316] bg-[#f97316] text-slate-950'
                  : 'border-[#1e293b] bg-[#090b10] text-slate-300'
              }`}
            >
              {ch.label}
            </button>
          ))}
        </div>

        {mainError ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-rose-200">
            <span>{mainError}</span>
            <Button size="sm" variant="ghost" onClick={loadSummary}>
              Reintentar
            </Button>
          </div>
        ) : mainLoading && !summaryData ? (
          <div className="space-y-2.5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[68px] rounded-2xl" />
            ))}
          </div>
        ) : !summaryData || summaryData.items.length === 0 ? (
          <EmptyState
            title="Aún no tienes movimientos este mes"
            description={`Tu actividad de ${currentMonthLabel} empieza limpia automáticamente. Puedes consultar meses anteriores en tu historial.`}
            actionLabel="Ver historial"
            onAction={() => {
              setSelectedMonth(null);
              setMode('history');
            }}
          />
        ) : (
          <div className="space-y-2.5">
            {summaryData.items.map(renderActivityRow)}
            {summaryData.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-[11px] text-[#94a3b8] tabular-nums">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={summaryData.page <= 1}
                  onClick={() => setMainPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Anterior
                </Button>
                <span>
                  Pág. {summaryData.page} / {summaryData.totalPages}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={summaryData.page >= summaryData.totalPages}
                  onClick={() => setMainPage((p) => Math.min(summaryData.totalPages, p + 1))}
                >
                  Siguiente
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
          </div>
        )}

        {hasExtensionEligible && onOpenExtension && (
          <div className="border-t border-[#1e293b] pt-3">
            <Button size="sm" variant="ghost" onClick={onOpenExtension}>
              ¿Necesitas más días? Pedir prórroga
            </Button>
          </div>
        )}
      </Card>

      {renderDetailSheet()}
    </div>
  );
};
