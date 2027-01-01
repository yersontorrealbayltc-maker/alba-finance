import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CreditInstallment } from '../../../shared/albaCredit/types';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { Badge, Button, Card } from '../ui/Primitives';

interface Props {
  installments: CreditInstallment[];
  bcvRate: number | null;
  onPayInstallment: (inst: CreditInstallment) => void;
}

const WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

export const ClientCalendarGrid: React.FC<Props> = ({ installments, bcvRate, onPayInstallment }) => {
  const today = todayIsoDate();
  const [monthCursor, setMonthCursor] = useState(() => today.slice(0, 7)); // YYYY-MM
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const [year, month] = monthCursor.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7; // Monday = 0

  const byDate = useMemo(() => {
    const map: Record<string, CreditInstallment[]> = {};
    installments.forEach((i) => {
      if (!map[i.dueDate]) map[i.dueDate] = [];
      map[i.dueDate].push(i);
    });
    return map;
  }, [installments]);

  const shiftMonth = (delta: number) => {
    const d = new Date(year, month - 1 + delta, 1);
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    setMonthCursor(next);
    setSelectedDay(null);
  };

  const monthLabel = new Date(year, month - 1, 1).toLocaleDateString('es-VE', {
    month: 'long',
    year: 'numeric',
  });

  const selectedItems = selectedDay ? byDate[selectedDay] || [] : [];

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            aria-label="Mes anterior"
            onClick={() => shiftMonth(-1)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] text-slate-300 hover:bg-slate-800"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <h3 className="text-sm font-extrabold capitalize text-white">{monthLabel}</h3>
          <button
            type="button"
            aria-label="Mes siguiente"
            onClick={() => shiftMonth(1)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#1e293b] text-slate-300 hover:bg-slate-800"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-[#94a3b8]">
          {WEEKDAYS.map((w) => (
            <div key={w} className="py-1">
              {w}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: firstWeekday }).map((_, i) => (
            <div key={`pad_${i}`} />
          ))}
          {Array.from({ length: daysInMonth }).map((_, idx) => {
            const dayNum = idx + 1;
            const iso = `${monthCursor}-${String(dayNum).padStart(2, '0')}`;
            const dayItems = byDate[iso] || [];
            const hasOverdue = dayItems.some((i) => i.status === 'vencida' || (i.status !== 'pagada' && i.dueDate < today));
            const hasPending = dayItems.some((i) => i.status !== 'pagada' && i.dueDate >= today);
            const hasPaid = dayItems.some((i) => i.status === 'pagada');
            const isSelected = selectedDay === iso;
            const isToday = iso === today;

            return (
              <button
                key={iso}
                type="button"
                onClick={() => setSelectedDay(iso)}
                className={`press-scale flex min-h-[46px] flex-col items-center justify-center rounded-xl border text-xs font-bold tabular-nums transition ${
                  isSelected
                    ? 'border-[#f97316] bg-orange-500/20 text-white'
                    : isToday
                      ? 'border-slate-600 bg-slate-800/80 text-white'
                      : 'border-[#1e293b] bg-[#090b10] text-slate-300 hover:border-[#334155]'
                }`}
              >
                <span>{dayNum}</span>
                {dayItems.length > 0 && (
                  <span className="mt-1 flex gap-0.5">
                    {hasOverdue && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />}
                    {hasPending && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
                    {hasPaid && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-4 border-t border-[#1e293b] pt-3 text-xs text-[#94a3b8]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Pagada
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> Por vencer
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Vencida
          </span>
        </div>
      </Card>

      {selectedDay && (
        <Card className="space-y-3">
          <h4 className="text-sm font-bold text-white">Cuotas del {formatShortDate(selectedDay)}</h4>
          {selectedItems.length === 0 ? (
            <p className="text-xs text-[#94a3b8]">No tienes cuotas programadas para este día.</p>
          ) : (
            <div className="space-y-2.5">
              {selectedItems.map((inst) => {
                const ves = bcvRate ? convertUsdCentsToVesCents(inst.remainingUsdCents, bcvRate) : null;
                const overdue = inst.status !== 'pagada' && inst.dueDate < today;
                return (
                  <div
                    key={inst.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5"
                  >
                    <div>
                      <p className="text-sm font-bold text-white">
                        Cuota {inst.installmentNumber} de {inst.totalInstallments}
                      </p>
                      <p className="text-xs font-extrabold text-orange-300 tabular-nums">
                        {formatUsdCents(inst.remainingUsdCents)}
                        {ves !== null && inst.remainingUsdCents > 0 ? ` · ${formatVesCents(ves)} (BCV)` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={inst.status === 'pagada' ? 'success' : overdue ? 'danger' : 'warning'}>
                        {inst.status === 'pagada' ? 'Pagada' : overdue ? 'Vencida' : inst.status}
                      </Badge>
                      {inst.status !== 'pagada' && inst.remainingUsdCents > 0 && (
                        <Button size="sm" variant="primary" onClick={() => onPayInstallment(inst)}>
                          Pagar
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}
    </div>
  );
};
