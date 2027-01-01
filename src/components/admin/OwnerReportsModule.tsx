import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, FileText } from 'lucide-react';
import type { FiadoAccount, FiadoPayment, FinanceLedgerEntry, GymCreditConfig } from '../../types';
import type { CreditInstallment } from '../../../shared/albaCredit/types';
import { evaluateDelinquency, formatMoney, roundMoney, todayIsoDate } from '../../utils/financeEngine';
import { downloadCsv } from '../../utils/csvExport';
import { openPrintablePdf } from '../../utils/pdfExport';
import { Badge, Button, Card, ChartCard } from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';

const DONUT_COLORS = ['#f97316', '#10b981', '#38bdf8', '#eab308', '#a855f7', '#64748b'];

type ReportId =
  | 'cartera'
  | 'vencida'
  | 'recuperacion'
  | 'pagos'
  | 'ingresos_gastos'
  | 'flujo'
  | 'personal'
  | 'evolucion';

interface Props {
  accounts: FiadoAccount[];
  payments: FiadoPayment[];
  ledger: FinanceLedgerEntry[];
  installments: CreditInstallment[];
  config: GymCreditConfig;
}

export const OwnerReportsModule: React.FC<Props> = ({ accounts, payments, ledger, installments, config }) => {
  const toast = useToast();
  const [activeReport, setActiveReport] = useState<ReportId>('cartera');
  const [scenario, setScenario] = useState<100 | 80 | 60>(100);
  const today = todayIsoDate();

  // Aging buckets: al día, 1-7, 8-30, >30 días
  const agingData = useMemo(() => {
    const b = { alDia: 0, d1_7: 0, d8_30: 0, d30p: 0 };
    accounts.forEach((a) => {
      if (a.currentDebt <= 0) return;
      const days = evaluateDelinquency(a, config).overdueDays;
      if (days <= 0) b.alDia = roundMoney(b.alDia + a.currentDebt);
      else if (days <= 7) b.d1_7 = roundMoney(b.d1_7 + a.currentDebt);
      else if (days <= 30) b.d8_30 = roundMoney(b.d8_30 + a.currentDebt);
      else b.d30p = roundMoney(b.d30p + a.currentDebt);
    });
    return [
      { bucket: 'Al día', monto: b.alDia },
      { bucket: '1–7 días', monto: b.d1_7 },
      { bucket: '8–30 días', monto: b.d8_30 },
      { bucket: '>30 días', monto: b.d30p },
    ];
  }, [accounts, config]);

  // Expenses donut: max 5 + "Otros"
  const expenseDonut = useMemo(() => {
    const map: Record<string, number> = {};
    ledger
      .filter((e) => e.kind === 'gasto')
      .forEach((e) => {
        map[e.category] = roundMoney((map[e.category] || 0) + e.amount);
      });
    const sorted = Object.entries(map)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
    if (sorted.length <= 5) return sorted;
    const top5 = sorted.slice(0, 5);
    const others = roundMoney(sorted.slice(5).reduce((s, x) => s + x.value, 0));
    return [...top5, { name: 'Otros', value: others }];
  }, [ledger]);

  // Monthly income vs expenses
  const monthlySeries = useMemo(() => {
    const map: Record<string, { month: string; ingresos: number; gastos: number; neto: number }> = {};
    ledger
      .filter((e) => e.status === 'pagado')
      .forEach((e) => {
        const m = e.date.slice(0, 7);
        if (!map[m]) map[m] = { month: m, ingresos: 0, gastos: 0, neto: 0 };
        if (e.kind === 'ingreso') map[m].ingresos = roundMoney(map[m].ingresos + e.amount);
        else map[m].gastos = roundMoney(map[m].gastos + e.amount);
        map[m].neto = roundMoney(map[m].ingresos - map[m].gastos);
      });
    return Object.values(map).sort((a, b) => a.month.localeCompare(b.month));
  }, [ledger]);

  // 30/60/90 Cashflow projection with scenario multiplier (100/80/60%)
  const projection = useMemo(() => {
    const todayMs = new Date(`${today}T00:00:00Z`).getTime();
    let d30 = 0;
    let d60 = 0;
    let d90 = 0;
    installments.forEach((i) => {
      if (i.status === 'pagada' || i.remainingUsdCents <= 0) return;
      const diff = Math.round((new Date(`${i.dueDate}T00:00:00Z`).getTime() - todayMs) / 86400000);
      const usd = i.remainingUsdCents / 100;
      if (diff <= 30) d30 = roundMoney(d30 + usd);
      if (diff <= 60) d60 = roundMoney(d60 + usd);
      if (diff <= 90) d90 = roundMoney(d90 + usd);
    });
    const mult = scenario / 100;
    return [
      { horizonte: '30 días', real: d30, estimado: roundMoney(d30 * mult) },
      { horizonte: '60 días', real: d60, estimado: roundMoney(d60 * mult) },
      { horizonte: '90 días', real: d90, estimado: roundMoney(d90 * mult) },
    ];
  }, [installments, today, scenario]);

  // Staff performance
  const staffSeries = useMemo(() => {
    const map: Record<string, { email: string; cobros: number; total: number }> = {};
    payments.forEach((p) => {
      const k = p.receivedByEmail || 'Sin asignar';
      if (!map[k]) map[k] = { email: k, cobros: 0, total: 0 };
      map[k].cobros += 1;
      map[k].total = roundMoney(map[k].total + p.amount);
    });
    return Object.values(map).sort((a, b) => b.total - a.total);
  }, [payments]);

  const cards: { id: ReportId; title: string; figure: string }[] = [
    { id: 'cartera', title: 'Cartera activa', figure: formatMoney(accounts.reduce((s, a) => s + a.currentDebt, 0)) },
    { id: 'vencida', title: 'Vencida por antigüedad', figure: formatMoney(agingData.slice(1).reduce((s, x) => s + x.monto, 0)) },
    { id: 'recuperacion', title: 'Recuperación', figure: formatMoney(payments.reduce((s, p) => s + p.amount, 0)) },
    { id: 'pagos', title: 'Pagos recibidos', figure: `${payments.length} pagos` },
    { id: 'ingresos_gastos', title: 'Ingresos y gastos', figure: `${monthlySeries.length} mes(es)` },
    { id: 'flujo', title: 'Flujo proyectado 30/60/90', figure: formatMoney(projection[2].estimado) },
    { id: 'personal', title: 'Gestión del personal', figure: `${staffSeries.length} operador(es)` },
    { id: 'evolucion', title: 'Evolución mensual', figure: formatMoney(monthlySeries.at(-1)?.neto || 0) },
  ];

  const handleExportCsv = () => {
    downloadCsv(
      `reporte-${activeReport}-${today}.csv`,
      ['Mes / Categoría', 'Valor 1', 'Valor 2'],
      monthlySeries.map((m) => [m.month, m.ingresos, m.gastos])
    );
    toast.success('Reporte CSV descargado');
  };

  const handleExportPdf = () => {
    openPrintablePdf({
      title: `Reporte Alba Finance · ${cards.find((c) => c.id === activeReport)?.title}`,
      subtitle: `Generado el ${today}`,
      summaryRows: cards.slice(0, 4).map((c) => ({ label: c.title, value: c.figure })),
      tableHeaders: ['Mes', 'Ingresos', 'Gastos', 'Neto'],
      tableRows: monthlySeries.map((m) => [m.month, formatMoney(m.ingresos), formatMoney(m.gastos), formatMoney(m.neto)]),
    });
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setActiveReport(c.id)}
            className={`press-scale rounded-[20px] border p-4 text-left transition ${
              activeReport === c.id ? 'border-[#f97316] bg-orange-500/15' : 'border-[#1e293b] bg-[#0f172a] hover:border-[#334155]'
            }`}
          >
            <p className="text-xs font-semibold text-[#94a3b8]">{c.title}</p>
            <p className="mt-1 text-xl font-extrabold text-white tabular-nums">{c.figure}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge tone="info">Reporte activo: {cards.find((c) => c.id === activeReport)?.title}</Badge>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={handleExportCsv}>
            <Download className="h-3.5 w-3.5" />
            <span>Exportar CSV</span>
          </Button>
          <Button size="sm" variant="primary" onClick={handleExportPdf}>
            <FileText className="h-3.5 w-3.5" />
            <span>Descargar PDF</span>
          </Button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <ChartCard
          questionTitle="¿Cómo se distribuye la cartera por antigüedad?"
          keyFigure={formatMoney(agingData.reduce((s, x) => s + x.monto, 0))}
          isEmpty={agingData.every((d) => d.monto === 0)}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={agingData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="bucket" stroke="#94a3b8" fontSize={11} />
              <YAxis stroke="#94a3b8" fontSize={11} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12 }} />
              <Bar dataKey="monto" fill="#f97316" radius={[8, 8, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          questionTitle="¿En qué categorías se va el gasto? (Top 5 + Otros)"
          keyFigure={formatMoney(expenseDonut.reduce((s, x) => s + x.value, 0))}
          isEmpty={expenseDonut.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={expenseDonut} dataKey="value" nameKey="name" innerRadius={50} outerRadius={82}>
                {expenseDonut.map((_, i) => (
                  <Cell key={i} fill={DONUT_COLORS[i % DONUT_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12 }} />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          questionTitle="¿Cuánto entra vs. cuánto sale cada mes?"
          keyFigure={formatMoney(monthlySeries.at(-1)?.neto || 0)}
          isEmpty={monthlySeries.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={monthlySeries}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="month" stroke="#94a3b8" fontSize={11} />
              <YAxis stroke="#94a3b8" fontSize={11} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12 }} />
              <Area type="monotone" dataKey="ingresos" stroke="#10b981" fill="#10b98133" />
              <Area type="monotone" dataKey="gastos" stroke="#f43f5e" fill="#f43f5e33" />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white">Proyección de cobro 30 / 60 / 90 días (Estimación)</h3>
              <p className="text-xs text-[#94a3b8]">Línea continua: programado · Punteada: escenario {scenario}%</p>
            </div>
            <div className="flex gap-1">
              {([100, 80, 60] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setScenario(sc)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                    scenario === sc ? 'bg-[#f97316] text-slate-950' : 'border border-[#334155] text-slate-300'
                  }`}
                >
                  {sc}%
                </button>
              ))}
            </div>
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={projection}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="horizonte" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12 }} />
                <Line type="monotone" dataKey="real" name="Cuotas reales" stroke="#f97316" strokeWidth={2.5} />
                <Line type="monotone" dataKey="estimado" name={`Escenario ${scenario}%`} stroke="#10b981" strokeDasharray="5 5" strokeWidth={2.5} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  );
};
