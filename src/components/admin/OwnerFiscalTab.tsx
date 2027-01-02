import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Download,
  FileText,
  Landmark,
  Plus,
  RefreshCw,
  Save,
} from 'lucide-react';
import {
  RECEIPT_TAX_DISCLAIMER,
  type FiscalConfig,
  type FiscalObligation,
} from '../../../shared/albaCredit/fiscalInflationEngine';
import { albaCreditApi } from '../../services/albaCreditClient';
import { downloadCsv } from '../../utils/csvExport';
import { openPrintablePdf } from '../../utils/pdfExport';
import { Badge, Button, Card, Input, Skeleton } from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';

function fmtEur(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}€${(Math.abs(cents) / 100).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtVes(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}Bs. ${(Math.abs(cents) / 100).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const ORIGIN_LABELS: Record<string, string> = {
  contado_app: 'Contado app',
  contado_caja: 'Contado caja',
  cuota: 'Cuota',
  inicial: 'Inicial',
  recargo: 'Recargo',
  mora: 'Mora',
  fiado_anterior: 'Fiado anterior',
};

export const OwnerFiscalTab: React.FC = () => {
  const toast = useToast();
  const [mode, setMode] = useState<'mensual' | 'anual'>('mensual');
  const [year, setYear] = useState('2027');
  const [month, setMonth] = useState('01');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingCfg, setSavingCfg] = useState(false);
  const [savingObl, setSavingObl] = useState(false);

  const [data, setData] = useState<Awaited<ReturnType<typeof albaCreditApi.getFiscalSummary>> | null>(null);

  // Editable config draft
  const [islrLimitStr, setIslrLimitStr] = useState('8400');
  const [islrConfirmed, setIslrConfirmed] = useState(false);
  const [taxCondition, setTaxCondition] = useState<FiscalConfig['taxCondition']>('no_configurado');
  const [ivaRateStr, setIvaRateStr] = useState('');
  const [muniRateStr, setMuniRateStr] = useState('');
  const [muniName, setMuniName] = useState('Bruzual (Chivacoa)');

  // Editable obligations
  const [obligations, setObligations] = useState<FiscalObligation[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await albaCreditApi.getFiscalSummary({ mode, year, month });
      setData(res);
      setIslrLimitStr(String(res.config.islrAnnualLimitEur ?? 8400));
      setIslrConfirmed(Boolean(res.config.islrLimitConfirmedByAccountant));
      setTaxCondition(res.config.taxCondition || 'no_configurado');
      setIvaRateStr(res.config.ivaRatePercent != null ? String(res.config.ivaRatePercent) : '');
      setMuniRateStr(res.config.municipalRatePercent != null ? String(res.config.municipalRatePercent) : '');
      setMuniName(res.config.municipalityName || 'Bruzual (Chivacoa)');
      setObligations(res.obligations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el módulo fiscal.');
    } finally {
      setLoading(false);
    }
  }, [mode, year, month]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveConfig = async () => {
    setSavingCfg(true);
    try {
      await albaCreditApi.updateFiscalConfig({
        islrAnnualLimitEur: Number(islrLimitStr) || 8400,
        islrLimitConfirmedByAccountant: islrConfirmed,
        taxCondition,
        ivaRatePercent: ivaRateStr.trim() ? Number(ivaRateStr) : null,
        municipalRatePercent: muniRateStr.trim() ? Number(muniRateStr) : null,
        municipalityName: muniName.trim() || 'Bruzual (Chivacoa)',
      });
      toast.success('Configuración fiscal guardada');
      await loadData();
    } catch (err) {
      toast.error('Error guardando configuración', err instanceof Error ? err.message : '');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleSaveObligations = async () => {
    setSavingObl(true);
    try {
      await albaCreditApi.updateFiscalObligations(obligations);
      toast.success('Calendario fiscal actualizado');
      await loadData();
    } catch (err) {
      toast.error('Error guardando obligaciones', err instanceof Error ? err.message : '');
    } finally {
      setSavingObl(false);
    }
  };

  const handleAddObligation = () => {
    setObligations((prev) => [
      ...prev,
      {
        id: `OBL_${Date.now().toString(36).toUpperCase()}`,
        type: 'Alcaldía',
        title: 'Nueva obligación fiscal',
        dueDate: `${year}-${month}-28`,
        remindDaysBefore: 7,
        status: 'pendiente',
        note: '',
      },
    ]);
  };

  const handleExportCsv = () => {
    if (!data) return;
    const headers = [
      'Fecha',
      'Tipo',
      'Origen',
      'Categoría',
      'Descripción',
      'Método',
      'Factura',
      'Monto_Bs',
      'Tasa_BCV_EUR',
      'Monto_EUR',
    ];
    const rows = data.ledger.rows.map((r) => [
      r.date,
      r.kind,
      ORIGIN_LABELS[r.origin] || r.origin,
      r.category,
      r.description,
      r.method,
      r.kind === 'gasto'
        ? r.hasInvoice
          ? `Con factura (${r.invoiceNumber || 'S/N'})`
          : 'Sin factura'
        : 'Recibo interno (NO factura)',
      (r.vesCents / 100).toFixed(2),
      r.bcvEurRate.toFixed(4),
      (r.eurCents / 100).toFixed(2),
    ]);
    downloadCsv(`alba_fiscal_${data.ledger.periodKey}.csv`, headers, rows);
    toast.success('CSV para contador descargado');
  };

  const handleExportPdf = () => {
    if (!data) return;
    const l = data.ledger;
    openPrintablePdf({
      title: `Libro Fiscal Alba Finance · ${l.mode === 'anual' ? `Año ${l.year}` : `Mes ${l.periodKey}`}`,
      subtitle: 'Resumen contable en Bolívares (Bs) y Euros (EUR) con tasa BCV del día de cada operación',
      summaryRows: [
        { label: 'Ingresos totales', value: `${fmtEur(l.totalIncomeEurCents)} (${fmtVes(l.totalIncomeVesCents)})` },
        { label: `Gastos con factura (${l.expensesWithInvoice.count})`, value: `${fmtEur(l.expensesWithInvoice.eurCents)} (${fmtVes(l.expensesWithInvoice.vesCents)})` },
        { label: `Gastos sin factura (${l.expensesWithoutInvoice.count})`, value: `${fmtEur(l.expensesWithoutInvoice.eurCents)} (${fmtVes(l.expensesWithoutInvoice.vesCents)})` },
        { label: 'Ganancia neta', value: `${fmtEur(l.netProfitEurCents)} (${fmtVes(l.netProfitVesCents)})` },
        { label: `Avance ISLR ${l.year} (${l.islr.statusLabel})`, value: `${fmtEur(l.islr.annualIncomeEurCents)} / ${fmtEur(l.islr.annualLimitEurCents)} (${l.islr.progressPercent}%)` },
        {
          label: 'IVA / Alcaldía',
          value: `IVA: ${l.iva.enabled && l.iva.estimatedVesCents != null ? `${l.iva.ratePercent}% (${fmtVes(l.iva.estimatedVesCents)})` : 'Sin configurar'} · Alcaldía: ${l.municipal.enabled && l.municipal.estimatedVesCents != null ? `${l.municipal.ratePercent}% (${fmtVes(l.municipal.estimatedVesCents)})` : 'Sin configurar'}`,
        },
      ],
      tableHeaders: ['Fecha', 'Tipo', 'Origen', 'Factura', 'Bs', 'Tasa EUR', 'EUR'],
      tableRows: l.rows.slice(0, 120).map((r) => [
        r.date,
        r.kind,
        ORIGIN_LABELS[r.origin] || r.origin,
        r.kind === 'gasto' ? (r.hasInvoice ? `Con factura ${r.invoiceNumber || ''}`.trim() : 'Sin factura') : 'Recibo (NO factura)',
        fmtVes(r.vesCents),
        r.bcvEurRate.toFixed(4),
        fmtEur(r.eurCents),
      ]),
      footerNote: RECEIPT_TAX_DISCLAIMER,
    });
  };

  if (loading && !data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  if (error) {
    return (
      <Card className="space-y-3 border-red-500/40 bg-red-500/10 text-center">
        <p className="text-sm font-bold text-red-200">{error}</p>
        <Button variant="secondary" onClick={loadData}>
          <RefreshCw className="h-4 w-4" />
          <span>Reintentar</span>
        </Button>
      </Card>
    );
  }

  const l = data?.ledger;
  if (!l) return null;

  return (
    <div className="space-y-4">
      {/* Legal receipt disclaimer */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <p>{RECEIPT_TAX_DISCLAIMER}</p>
      </div>

      {/* Period selector + Export */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#1e293b] bg-[#090b10] p-1">
            {(['mensual', 'anual'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`min-h-[38px] rounded-lg px-3 text-xs font-bold transition ${
                  mode === m ? 'bg-[#f97316] text-slate-950' : 'text-slate-300'
                }`}
              >
                {m === 'mensual' ? 'Libro mensual' : 'Libro anual'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="min-h-[40px] rounded-xl border border-[#334155] bg-[#090b10] px-2.5 text-xs font-bold text-white"
            >
              {['2025', '2026', '2027', '2028'].map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
            {mode === 'mensual' && (
              <select
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                className="min-h-[40px] rounded-xl border border-[#334155] bg-[#090b10] px-2.5 text-xs font-bold text-white"
              >
                {['01','02','03','04','05','06','07','08','09','10','11','12'].map((m) => (
                  <option key={m} value={m}>Mes {m}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" size="sm" onClick={handleExportCsv}>
            <Download className="h-4 w-4" />
            <span>CSV contador</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={handleExportPdf}>
            <FileText className="h-4 w-4" />
            <span>PDF contador</span>
          </Button>
        </div>
      </Card>

      {/* Main summary in Bs and EUR */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
        <Card className="space-y-1 border-emerald-500/30">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Ingresos ({l.periodKey})</p>
          <p className="text-lg font-extrabold text-emerald-400">{fmtEur(l.totalIncomeEurCents)}</p>
          <p className="text-xs text-slate-300">{fmtVes(l.totalIncomeVesCents)}</p>
        </Card>
        <Card className="space-y-1 border-red-500/30">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Gastos totales</p>
          <p className="text-lg font-extrabold text-red-400">{fmtEur(l.totalExpenseEurCents)}</p>
          <p className="text-xs text-slate-300">{fmtVes(l.totalExpenseVesCents)}</p>
          <p className="text-[11px] text-[#94a3b8]">
            Con factura: {fmtEur(l.expensesWithInvoice.eurCents)} ({l.expensesWithInvoice.count}) · Sin factura:{' '}
            {fmtEur(l.expensesWithoutInvoice.eurCents)} ({l.expensesWithoutInvoice.count})
          </p>
        </Card>
        <Card className="space-y-1 border-orange-500/35">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Ganancia neta</p>
          <p className={`text-lg font-extrabold ${l.netProfitEurCents >= 0 ? 'text-white' : 'text-red-400'}`}>
            {fmtEur(l.netProfitEurCents)}
          </p>
          <p className="text-xs text-[#f97316]">{fmtVes(l.netProfitVesCents)}</p>
        </Card>
      </div>

      {/* Income by origin */}
      <Card className="space-y-2.5">
        <h3 className="text-sm font-extrabold text-white">Ingresos por origen (BCV del día)</h3>
        {l.incomeByOrigin.length === 0 ? (
          <p className="text-xs text-[#94a3b8]">Sin ingresos confirmados en este período.</p>
        ) : (
          <div className="space-y-2 tabular-nums">
            {l.incomeByOrigin.map((o) => (
              <div key={o.origin} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-xs">
                <div>
                  <p className="font-bold text-white">{ORIGIN_LABELS[o.origin] || o.origin}</p>
                  <p className="text-[11px] text-[#94a3b8]">{o.count} movimiento(s)</p>
                </div>
                <div className="text-right">
                  <p className="font-extrabold text-emerald-400">{fmtEur(o.eurCents)}</p>
                  <p className="text-[11px] text-slate-300">{fmtVes(o.vesCents)}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ISLR progress */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark className="h-4 w-4 text-[#f97316]" />
            <h3 className="text-sm font-extrabold text-white">Avance frente al límite anual ISLR ({l.year})</h3>
          </div>
          <Badge tone={l.islr.confirmedByAccountant ? 'success' : 'warning'}>
            {l.islr.statusLabel}
          </Badge>
        </div>
        <div className="space-y-1.5 tabular-nums">
          <div className="flex justify-between text-xs">
            <span className="text-[#94a3b8]">Acumulado anual</span>
            <strong className="text-white">
              {fmtEur(l.islr.annualIncomeEurCents)} / {fmtEur(l.islr.annualLimitEurCents)} ({l.islr.progressPercent}%)
            </strong>
          </div>
          <div className="h-3 w-full overflow-hidden rounded-full bg-[#1e293b]">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                l.islr.exceeded ? 'bg-red-500' : l.islr.progressPercent >= 80 ? 'bg-amber-400' : 'bg-[#f97316]'
              }`}
              style={{ width: `${Math.min(100, l.islr.progressPercent)}%` }}
            />
          </div>
          <p className="text-[11px] text-[#94a3b8]">
            Restante antes del límite: <strong>{fmtEur(l.islr.remainingEurCents)}</strong>
          </p>
        </div>

        {/* Fiscal config editor (ISLR limit + IVA / Municipal optional rates) */}
        <div className="space-y-2.5 border-t border-[#1e293b] pt-3">
          <p className="text-xs font-bold text-slate-200">Configuración fiscal (editable)</p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Input
              label="Límite anual ISLR (EUR)"
              type="number"
              value={islrLimitStr}
              onChange={(e) => setIslrLimitStr(e.target.value)}
            />
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-300">Condición fiscal</label>
              <select
                value={taxCondition}
                onChange={(e) => setTaxCondition(e.target.value as FiscalConfig['taxCondition'])}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-xs font-bold text-white"
              >
                <option value="no_configurado">Sin configurar (no calcular IVA/Alcaldía)</option>
                <option value="exento">Exento / No sujeto a IVA</option>
                <option value="contribuyente_ordinario">Contribuyente ordinario (IVA)</option>
              </select>
            </div>
            {taxCondition === 'contribuyente_ordinario' && (
              <Input
                label="Tasa IVA (%)"
                type="number"
                placeholder="Ej. 16"
                value={ivaRateStr}
                onChange={(e) => setIvaRateStr(e.target.value)}
              />
            )}
            {taxCondition !== 'no_configurado' && (
              <Input
                label={`Alícuota Alcaldía (${muniName}) %`}
                type="number"
                placeholder="Ej. 1.5"
                value={muniRateStr}
                onChange={(e) => setMuniRateStr(e.target.value)}
              />
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={islrConfirmed}
              onChange={(e) => setIslrConfirmed(e.target.checked)}
              className="h-4 w-4 accent-[#f97316]"
            />
            <span>Ya confirmé este límite con mi contador</span>
          </label>
          <div className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3 text-xs space-y-1 tabular-nums">
            <div className="flex justify-between">
              <span className="text-[#94a3b8]">IVA estimado</span>
              <strong className="text-white">
                {l.iva.enabled && l.iva.estimatedVesCents != null
                  ? `${fmtVes(l.iva.estimatedVesCents)} (${l.iva.ratePercent}%)`
                  : 'Sin calcular (carga condición y tasa)'}
              </strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3b8]">Alcaldía ({l.municipal.municipalityName})</span>
              <strong className="text-white">
                {l.municipal.enabled && l.municipal.estimatedVesCents != null
                  ? `${fmtVes(l.municipal.estimatedVesCents)} (${l.municipal.ratePercent}%)`
                  : 'Sin calcular (carga condición y tasa)'}
              </strong>
            </div>
          </div>
          <Button variant="primary" size="sm" loading={savingCfg} onClick={handleSaveConfig}>
            <Save className="h-4 w-4" />
            <span>Guardar configuración fiscal</span>
          </Button>
        </div>
      </Card>

      {/* Editable Obligations Calendar */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-[#f97316]" />
            <h3 className="text-sm font-extrabold text-white">Calendario de obligaciones</h3>
          </div>
          <Button variant="secondary" size="sm" onClick={handleAddObligation}>
            <Plus className="h-4 w-4" />
            <span>Agregar</span>
          </Button>
        </div>
        <div className="space-y-2.5">
          {obligations.map((o, idx) => (
            <div key={o.id} className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={o.type}
                  onChange={(e) => {
                    const next = [...obligations];
                    next[idx] = { ...o, type: e.target.value };
                    setObligations(next);
                  }}
                  className="min-h-[40px] rounded-xl border border-[#334155] bg-[#0f172a] px-2.5 text-xs font-bold text-white"
                  placeholder="Tipo (ISLR/IVA/Alcaldía)"
                />
                <input
                  type="date"
                  value={o.dueDate}
                  onChange={(e) => {
                    const next = [...obligations];
                    next[idx] = { ...o, dueDate: e.target.value };
                    setObligations(next);
                  }}
                  className="min-h-[40px] rounded-xl border border-[#334155] bg-[#0f172a] px-2.5 text-xs font-bold text-white"
                />
              </div>
              <input
                value={o.title}
                onChange={(e) => {
                  const next = [...obligations];
                  next[idx] = { ...o, title: e.target.value };
                  setObligations(next);
                }}
                className="min-h-[40px] w-full rounded-xl border border-[#334155] bg-[#0f172a] px-2.5 text-xs text-white"
                placeholder="Descripción de la obligación"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={o.status}
                  onChange={(e) => {
                    const next = [...obligations];
                    next[idx] = { ...o, status: e.target.value as FiscalObligation['status'] };
                    setObligations(next);
                  }}
                  className="min-h-[40px] rounded-xl border border-[#334155] bg-[#0f172a] px-2.5 text-xs font-bold text-white"
                >
                  <option value="pendiente">Pendiente</option>
                  <option value="en_curso">En curso</option>
                  <option value="cumplida">Cumplida</option>
                </select>
                <input
                  type="number"
                  value={o.remindDaysBefore}
                  onChange={(e) => {
                    const next = [...obligations];
                    next[idx] = { ...o, remindDaysBefore: Number(e.target.value) || 0 };
                    setObligations(next);
                  }}
                  className="min-h-[40px] rounded-xl border border-[#334155] bg-[#0f172a] px-2.5 text-xs text-white"
                  placeholder="Avisar N días antes"
                />
              </div>
            </div>
          ))}
        </div>
        <Button variant="primary" size="sm" loading={savingObl} onClick={handleSaveObligations}>
          <Save className="h-4 w-4" />
          <span>Guardar calendario</span>
        </Button>
      </Card>
    </div>
  );
};
