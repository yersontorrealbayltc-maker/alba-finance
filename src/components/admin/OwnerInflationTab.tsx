import React, { useCallback, useEffect, useState } from 'react';
import {
  Flame,
  Lock,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { albaCreditApi } from '../../services/albaCreditClient';
import { Badge, Button, Card, Input, Skeleton } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';

function fmtVes(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}Bs. ${(Math.abs(cents) / 100).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const OwnerInflationTab: React.FC = () => {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncingInpc, setSyncingInpc] = useState(false);

  const [data, setData] = useState<Awaited<ReturnType<typeof albaCreditApi.getInflationSummary>> | null>(null);

  // Manual INPC form
  const [inpcMonth, setInpcMonth] = useState('2026-12');
  const [inpcValue, setInpcValue] = useState('');
  const [inpcNote, setInpcNote] = useState('');
  const [savingInpc, setSavingInpc] = useState(false);

  // "Usé estos bolívares" BottomSheet
  const [freezeTarget, setFreezeTarget] = useState<
    Awaited<ReturnType<typeof albaCreditApi.getInflationSummary>>['metrics']['vesItems'][number] | null
  >(null);
  const [freezeAmountVes, setFreezeAmountVes] = useState('');
  const [freezeDate, setFreezeDate] = useState('');
  const [freezeDest, setFreezeDest] = useState<'gasto' | 'cambio_divisas' | 'otro'>('cambio_divisas');
  const [freezeNote, setFreezeNote] = useState('');
  const [savingFreeze, setSavingFreeze] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await albaCreditApi.getInflationSummary();
      setData(res);
      setFreezeDate(res.serverTodayCaracas);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el módulo de inflación.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSyncInpc = async () => {
    setSyncingInpc(true);
    try {
      const res = await albaCreditApi.syncInpcBcv();
      if (res.synced && res.record) {
        toast.success('INPC sincronizado', `Mes ${res.record.month}: ${res.record.value} (${res.record.source})`);
        await loadData();
      } else {
        toast.info('BCV no publicó o no respondió', res.message || 'Usa la carga manual identificada abajo.');
      }
    } catch (err) {
      toast.error('Error sincronizando INPC', err instanceof Error ? err.message : '');
    } finally {
      setSyncingInpc(false);
    }
  };

  const handleSaveManualInpc = async () => {
    const val = Number(String(inpcValue).replace(',', '.'));
    if (!/^\d{4}-\d{2}$/.test(inpcMonth) || !Number.isFinite(val) || val <= 0) {
      toast.warning('Verifica el mes (YYYY-MM) y el valor del INPC.');
      return;
    }
    setSavingInpc(true);
    try {
      await albaCreditApi.saveManualInpc({ month: inpcMonth, value: val, note: inpcNote.trim() });
      toast.success('INPC manual registrado', `Mes ${inpcMonth} guardado con tu firma.`);
      setInpcValue('');
      setInpcNote('');
      await loadData();
    } catch (err) {
      toast.error('No se pudo guardar INPC', err instanceof Error ? err.message : '');
    } finally {
      setSavingInpc(false);
    }
  };

  const openFreezeSheet = (
    item: Awaited<ReturnType<typeof albaCreditApi.getInflationSummary>>['metrics']['vesItems'][number]
  ) => {
    setFreezeTarget(item);
    setFreezeAmountVes((item.remainingVesCents / 100).toFixed(2));
    setFreezeDate(data?.serverTodayCaracas || item.date);
    setFreezeDest('cambio_divisas');
    setFreezeNote('');
  };

  const handleSubmitFreeze = async () => {
    if (!freezeTarget) return;
    const vesNum = Number(String(freezeAmountVes).replace(',', '.'));
    if (!Number.isFinite(vesNum) || vesNum <= 0) {
      toast.warning('Ingresa un monto en Bs mayor a 0.');
      return;
    }
    setSavingFreeze(true);
    try {
      await albaCreditApi.recordVesUsage({
        ledgerId: freezeTarget.ledgerId,
        usedVesCents: Math.round(vesNum * 100),
        usedDate: freezeDate,
        destination: freezeDest,
        note: freezeNote.trim(),
      });
      toast.success('Bolívares congelados', 'El cálculo de cambio e inflación se congeló en esa fecha.');
      setFreezeTarget(null);
      await loadData();
    } catch (err) {
      toast.error('No se pudo registrar el uso', err instanceof Error ? err.message : '');
    } finally {
      setSavingFreeze(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-56" />
        <Skeleton className="h-44" />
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

  const m = data?.metrics;
  if (!m) return null;

  return (
    <div className="space-y-4">
      {/* 4 Headline Cards (NO double-counting) */}
      <div className="grid grid-cols-2 gap-2.5 tabular-nums">
        <Card className="space-y-1 border-[#1e293b]">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Ganancia nominal</p>
          <p className="text-lg font-extrabold text-white">{formatUsdCents(m.nominalProfitUsdCents)}</p>
          <p className="text-[11px] text-[#94a3b8]">Ingresos − gastos</p>
        </Card>
        <Card className="space-y-1 border-amber-500/35">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Perdido por cambio</p>
          <p className="text-lg font-extrabold text-amber-400">-{formatUsdCents(m.totalFxLossUsdCents)}</p>
          <p className="text-[11px] text-[#94a3b8]">Por mantener Bs sin cambiar</p>
        </Card>
        <Card className="space-y-1 border-red-500/35">
          <p className="text-[11px] font-bold uppercase text-[#94a3b8]">Perdido por inflación</p>
          <p className="text-lg font-extrabold text-red-400">-{formatUsdCents(m.totalInflationLossUsdCents)}</p>
          <p className="text-[11px] text-[#94a3b8]">
            {fmtVes(m.totalInflationLossVesCents)} {m.currentInpc.isEstimated ? '· estimado' : ''}
          </p>
        </Card>
        <Card className="space-y-1 border-emerald-500/40 bg-emerald-500/5">
          <p className="text-[11px] font-bold uppercase text-emerald-300">Ganancia real</p>
          <p className={`text-lg font-extrabold ${m.realProfitUsdCents >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {formatUsdCents(m.realProfitUsdCents)}
          </p>
          <p className="text-[10px] text-emerald-200/80">
            Sin doble conteo (usa mayor pérdida: {m.dominantLossType === 'cambio' ? 'cambio' : 'inflación'})
          </p>
        </Card>
      </div>

      {/* USD Debt Protection */}
      <Card className="flex flex-wrap items-center justify-between gap-3 border-sky-500/35 bg-sky-500/10">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-sky-200">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            <span>Protección de deudas en USD (tasa del día)</span>
          </div>
          <p className="text-[11px] text-sky-200/80">
            Deuda activa en USD: <strong>{formatUsdCents(m.usdDebtProtection.openUsdDebtCents)}</strong> · Tasa hoy: Bs.{' '}
            {m.todayBcvRate.toFixed(4)}
          </p>
        </div>
        <div className="text-right tabular-nums">
          <p className="text-base font-extrabold text-sky-300">
            +{formatUsdCents(m.usdDebtProtection.protectedUsdCents)}
          </p>
          <p className="text-[11px] text-sky-200">
            Protegido: {fmtVes(m.usdDebtProtection.protectedVesCents)}
          </p>
        </div>
      </Card>

      {/* Monthly Nominal vs Real Profit Chart */}
      <Card className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-white">Ganancia nominal vs real (mensual)</h3>
          <TrendingDown className="h-4 w-4 text-[#f97316]" />
        </div>
        {m.monthlySeries.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#94a3b8]">Aún no hay movimientos suficientes para graficar.</p>
        ) : (
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={m.monthlySeries} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="month" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12, fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="nominalProfitUsd" name="Nominal ($)" fill="#64748b" radius={[6, 6, 0, 0]} />
                <Line type="monotone" dataKey="realProfitUsd" name="Real ($)" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      {/* Official INPC Panel (BCV + Identified Manual Fallback) */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Flame className="h-4 w-4 text-[#f97316]" />
            <h3 className="text-sm font-extrabold text-white">INPC Oficial (bcv.org.ve)</h3>
          </div>
          <Button variant="secondary" size="sm" loading={syncingInpc} onClick={handleSyncInpc}>
            <RefreshCw className="h-4 w-4" />
            <span>Sincronizar BCV</span>
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] p-3 text-xs tabular-nums">
          <div>
            <p className="font-bold text-white">
              {m.currentInpc.available
                ? `INPC vigente: ${m.currentInpc.value}`
                : 'Sin INPC cargado todavía'}
            </p>
            <p className="text-[11px] text-[#94a3b8]">
              {m.currentInpc.available
                ? m.currentInpc.isEstimated
                  ? `Estimado con último mes publicado: ${m.currentInpc.estimatedFromMonth} (nunca se inventan meses)`
                  : `Publicado para ${m.currentInpc.month} · Fuente: ${m.currentInpc.source}`
                : 'Sincroniza desde bcv.org.ve o carga el último valor oficial manualmente.'}
            </p>
          </div>
          {m.currentInpc.isEstimated && <Badge tone="warning">Estimado</Badge>}
        </div>

        <div className="space-y-2 border-t border-[#1e293b] pt-3">
          <p className="text-xs font-bold text-slate-200">Carga manual identificada (si BCV no responde)</p>
          <div className="grid grid-cols-2 gap-2">
            <Input label="Mes (YYYY-MM)" type="month" value={inpcMonth} onChange={(e) => setInpcMonth(e.target.value)} />
            <Input label="Valor INPC" type="number" placeholder="Ej. 14250.5" value={inpcValue} onChange={(e) => setInpcValue(e.target.value)} />
          </div>
          <Input label="Nota / fuente (opcional)" placeholder="Ej. Comunicado BCV" value={inpcNote} onChange={(e) => setInpcNote(e.target.value)} />
          <Button variant="primary" size="sm" loading={savingInpc} onClick={handleSaveManualInpc}>
            Guardar INPC manual
          </Button>
        </div>
      </Card>

      {/* Per-VES-collection list with "Usé estos bolívares" button */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-[#f97316]" />
            <h3 className="text-sm font-extrabold text-white">Cobros en bolívares</h3>
          </div>
          <span className="text-[11px] text-[#94a3b8] tabular-nums">
            Activos: {fmtVes(m.totalActiveVesCents)}
          </span>
        </div>

        {m.vesItems.length === 0 ? (
          <p className="text-xs text-[#94a3b8]">No hay cobros en bolívares registrados todavía.</p>
        ) : (
          <div className="space-y-2.5 tabular-nums">
            {m.vesItems.map((item) => (
              <div key={item.ledgerId} className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-extrabold text-white">{item.customerName} · {item.description}</p>
                    <p className="text-[11px] text-[#94a3b8]">
                      {item.date} · {fmtVes(item.totalVesCents)} (Tasa Bs. {item.rateAtCollection.toFixed(2)} = {formatUsdCents(item.usdAtCollectionCents)})
                    </p>
                  </div>
                  <Badge tone={item.frozen ? 'success' : 'warning'}>
                    {item.frozen ? 'Congelado' : `Quedan ${fmtVes(item.remainingVesCents)}`}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#0f172a] p-2 text-[11px]">
                  <div>
                    <span className="block text-[#94a3b8]">Pérdida cambiaria</span>
                    <strong className="text-amber-400">-{formatUsdCents(item.fxLossUsdCents)}</strong>
                  </div>
                  <div>
                    <span className="block text-[#94a3b8]">Poder de compra {item.inpcEstimated ? '(est.)' : ''}</span>
                    <strong className="text-red-300">{fmtVes(item.purchasingPowerVesCents)}</strong>
                  </div>
                </div>

                {!item.frozen && (
                  <Button variant="secondary" size="sm" onClick={() => openFreezeSheet(item)} className="w-full">
                    <Lock className="h-3.5 w-3.5" />
                    <span>Usé estos bolívares</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Freeze Bs BottomSheet */}
      <BottomSheet
        open={Boolean(freezeTarget)}
        onClose={() => setFreezeTarget(null)}
        title="Usé estos bolívares"
      >
        {freezeTarget && (
          <div className="space-y-3 text-xs">
            <p className="text-[#94a3b8]">
              Cobro de <strong>{freezeTarget.customerName}</strong> ({freezeTarget.date}). Disponible sin congelar:{' '}
              <strong className="text-white">{fmtVes(freezeTarget.remainingVesCents)}</strong>.
            </p>
            <Input
              label="Monto en Bs usado (total o parcial) *"
              type="number"
              value={freezeAmountVes}
              onChange={(e) => setFreezeAmountVes(e.target.value)}
            />
            <Input
              label="Fecha en que los usaste *"
              type="date"
              value={freezeDate}
              onChange={(e) => setFreezeDate(e.target.value)}
            />
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-300">Destino</label>
              <select
                value={freezeDest}
                onChange={(e) => setFreezeDest(e.target.value as 'gasto' | 'cambio_divisas' | 'otro')}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-xs font-bold text-white"
              >
                <option value="cambio_divisas">Cambiado a divisas (USD/USDT)</option>
                <option value="gasto">Gastado en operación del gym</option>
                <option value="otro">Otro uso</option>
              </select>
            </div>
            <Input
              label="Nota opcional"
              placeholder="Ej. Pago de electricidad o compra de divisas"
              value={freezeNote}
              onChange={(e) => setFreezeNote(e.target.value)}
            />
            <Button variant="primary" loading={savingFreeze} onClick={handleSubmitFreeze} className="w-full">
              Congelar cálculo en esta fecha
            </Button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
