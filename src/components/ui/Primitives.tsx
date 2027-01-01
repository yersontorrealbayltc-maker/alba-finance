import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, HelpCircle, Info, ShieldAlert } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'md' | 'sm';
  loading?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...rest
}) => {
  const base =
    'press-scale inline-flex items-center justify-center gap-2 font-bold rounded-[14px] disabled:opacity-45 disabled:cursor-not-allowed select-none';
  const sizing = size === 'sm' ? 'min-h-[40px] px-3.5 text-xs' : 'min-h-[48px] px-5 text-sm';
  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-[#f97316] text-slate-950 hover:bg-[#fb923c] shadow-lg shadow-orange-500/20',
    secondary: 'border border-[#334155] bg-[#0f172a] text-[#f1f5f9] hover:border-orange-500/60 hover:bg-slate-800',
    ghost: 'bg-transparent text-slate-300 hover:bg-slate-800/80 hover:text-white',
    danger: 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25',
  };
  return (
    <button
      disabled={disabled || loading}
      className={`${base} ${sizing} ${variants[variant]} ${className}`}
      {...rest}
    >
      {loading && (
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      {children}
    </button>
  );
};

export const Card: React.FC<{
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
}> = ({ children, className = '', onClick }) => (
  <div
    onClick={onClick}
    className={`animate-alba-card rounded-[20px] border border-[#1e293b] bg-[#0f172a] p-5 ${
      onClick ? 'cursor-pointer transition hover:border-[#334155]' : ''
    } ${className}`}
  >
    {children}
  </div>
);

export type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export const Badge: React.FC<{
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}> = ({ tone = 'neutral', children, className = '' }) => {
  const styles: Record<BadgeTone, string> = {
    success: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    warning: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    danger: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
    info: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
    neutral: 'border-slate-700 bg-slate-800/80 text-slate-300',
  };
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? Clock
        : tone === 'danger'
          ? ShieldAlert
          : tone === 'info'
            ? Info
            : AlertTriangle;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${styles[tone]} ${className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
};

export const StatCard: React.FC<{
  label: string;
  value: string;
  sublabel?: string;
  delta?: string;
  deltaPositive?: boolean;
  tone?: 'default' | 'emerald' | 'orange' | 'rose';
  onClick?: () => void;
}> = ({ label, value, sublabel, delta, deltaPositive, tone = 'default', onClick }) => {
  const accents = {
    default: 'border-[#1e293b] bg-[#0f172a]',
    emerald: 'border-emerald-500/30 bg-gradient-to-br from-emerald-500/15 to-[#0f172a]',
    orange: 'border-orange-500/30 bg-gradient-to-br from-orange-500/12 to-[#0f172a]',
    rose: 'border-rose-500/30 bg-gradient-to-br from-rose-500/12 to-[#0f172a]',
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`animate-alba-card w-full rounded-[20px] border p-5 text-left transition ${accents[tone]} ${
        onClick ? 'cursor-pointer hover:border-[#334155]' : 'cursor-default'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#94a3b8]">{label}</span>
        {delta && (
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
              deltaPositive ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            {delta}
          </span>
        )}
      </div>
      <p className="mt-2 text-2xl font-extrabold text-[#f1f5f9] tabular-nums">{value}</p>
      {sublabel && <p className="mt-1 text-xs text-[#94a3b8]">{sublabel}</p>}
    </button>
  );
};

export interface TabOption<T extends string> {
  id: T;
  label: string;
  badge?: number;
}

export function Tabs<T extends string>({
  items,
  active,
  onChange,
  className = '',
}: {
  items: TabOption<T>[];
  active: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={`flex gap-1.5 overflow-x-auto rounded-2xl border border-[#1e293b] bg-[#0f172a] p-1 ${className}`}
    >
      {items.map((item) => {
        const isActive = item.id === active;
        return (
          <button
            key={item.id}
            role="tab"
            type="button"
            aria-selected={isActive}
            onClick={() => onChange(item.id)}
            className={`press-scale inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition ${
              isActive ? 'bg-[#f97316] text-slate-950 shadow' : 'text-[#94a3b8] hover:bg-slate-800 hover:text-white'
            }`}
          >
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] font-extrabold ${
                  isActive ? 'bg-slate-950 text-orange-400' : 'bg-orange-500/20 text-orange-300'
                }`}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export const Stepper: React.FC<{
  steps: string[];
  current: number; // 0-indexed
}> = ({ steps, current }) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between text-xs font-semibold text-[#94a3b8]">
      <span>
        Paso {current + 1} de {steps.length}: <strong className="text-[#f1f5f9]">{steps[current]}</strong>
      </span>
      <span className="tabular-nums">{Math.round(((current + 1) / steps.length) * 100)}%</span>
    </div>
    <div className="h-2 w-full overflow-hidden rounded-full bg-[#1e293b]">
      <div
        className="h-full rounded-full bg-gradient-to-r from-[#f97316] to-[#d97706] transition-all duration-300"
        style={{ width: `${((current + 1) / steps.length) * 100}%` }}
      />
    </div>
  </div>
);

export const Input: React.FC<
  React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string; hint?: string }
> = ({ label, error, hint, className = '', id, ...rest }) => {
  const inputId = id || (label ? `in_${label.replace(/\W+/g, '_').toLowerCase()}` : undefined);
  return (
    <div className="space-y-1">
      {label && (
        <label htmlFor={inputId} className="block text-xs font-semibold text-slate-300">
          {label}
        </label>
      )}
      <input
        id={inputId}
        className={`min-h-[48px] w-full rounded-[14px] border bg-[#090b10] px-3.5 text-sm text-[#f1f5f9] placeholder:text-slate-500 ${
          error ? 'animate-alba-shake border-rose-500' : 'border-[#334155] focus:border-[#f97316]'
        } ${className}`}
        {...rest}
      />
      {error && <p className="text-xs font-medium text-rose-400">{error}</p>}
      {!error && hint && <p className="text-xs text-[#94a3b8]">{hint}</p>}
    </div>
  );
};

export const MoneyInput: React.FC<{
  label: string;
  value: string;
  onChange: (val: string) => void;
  currency?: 'USD' | 'VES';
  error?: string;
  placeholder?: string;
}> = ({ label, value, onChange, currency = 'USD', error, placeholder = '0.00' }) => (
  <div className="space-y-1">
    <label className="block text-xs font-semibold text-slate-300">{label}</label>
    <div className="relative">
      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-[#94a3b8]">
        {currency === 'USD' ? '$' : 'Bs.'}
      </span>
      <input
        type="number"
        step="0.01"
        min="0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`min-h-[48px] w-full rounded-[14px] border bg-[#090b10] pl-11 pr-3.5 text-sm font-bold text-[#f1f5f9] tabular-nums ${
          error ? 'animate-alba-shake border-rose-500' : 'border-[#334155] focus:border-[#f97316]'
        }`}
      />
    </div>
    {error && <p className="text-xs font-medium text-rose-400">{error}</p>}
  </div>
);

export const DateRange: React.FC<{
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}> = ({ from, to, onChange }) => (
  <div className="flex flex-wrap items-center gap-2">
    <input
      type="date"
      aria-label="Fecha desde"
      value={from}
      onChange={(e) => onChange(e.target.value, to)}
      className="min-h-[40px] rounded-xl border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
    />
    <span className="text-xs text-[#94a3b8]">a</span>
    <input
      type="date"
      aria-label="Fecha hasta"
      value={to}
      onChange={(e) => onChange(from, e.target.value)}
      className="min-h-[40px] rounded-xl border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
    />
  </div>
);

export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ icon, title, description, actionLabel, onAction }) => (
  <div className="flex flex-col items-center justify-center rounded-[20px] border border-dashed border-[#334155] bg-[#0f172a]/50 px-6 py-10 text-center">
    {icon && <div className="mb-3 text-orange-400">{icon}</div>}
    <h3 className="text-sm font-bold text-[#f1f5f9]">{title}</h3>
    <p className="mt-1 max-w-sm text-xs text-[#94a3b8]">{description}</p>
    {actionLabel && onAction && (
      <Button variant="secondary" size="sm" onClick={onAction} className="mt-4">
        {actionLabel}
      </Button>
    )}
  </div>
);

export const Skeleton: React.FC<{ className?: string }> = ({ className = 'h-24 w-full' }) => (
  <div className={`animate-pulse rounded-[20px] bg-slate-800/70 ${className}`} />
);

export const ChartCard: React.FC<{
  questionTitle: string;
  keyFigure: string;
  subtitle?: string;
  isEmpty?: boolean;
  emptyText?: string;
  children: React.ReactNode;
}> = ({ questionTitle, keyFigure, subtitle, isEmpty, emptyText = 'Aún no hay datos suficientes para graficar.', children }) => (
  <Card className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="text-sm font-bold text-[#f1f5f9]">{questionTitle}</h3>
        {subtitle && <p className="text-xs text-[#94a3b8]">{subtitle}</p>}
      </div>
      <span className="text-lg font-extrabold text-orange-400 tabular-nums">{keyFigure}</span>
    </div>
    {isEmpty ? (
      <p className="py-10 text-center text-xs text-[#94a3b8]">{emptyText}</p>
    ) : (
      <div className="h-56 w-full">{children}</div>
    )}
  </Card>
);

export function DataTable<T>({
  columns,
  rows,
  emptyTitle = 'Sin registros',
  emptyDescription = 'No se encontraron datos para los filtros actuales.',
  onRowClick,
}: {
  columns: { key: string; header: string; align?: 'left' | 'right'; render: (row: T) => React.ReactNode }[];
  rows: T[];
  emptyTitle?: string;
  emptyDescription?: string;
  onRowClick?: (row: T) => void;
}) {
  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }
  return (
    <div className="overflow-x-auto rounded-[20px] border border-[#1e293b] bg-[#0f172a]">
      <table className="w-full text-left text-xs tabular-nums">
        <thead>
          <tr className="border-b border-[#1e293b] text-[#94a3b8]">
            {columns.map((c) => (
              <th key={c.key} className={`px-4 py-3 font-semibold ${c.align === 'right' ? 'text-right' : ''}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1e293b]/70">
          {rows.map((row, idx) => (
            <tr
              key={idx}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={onRowClick ? 'cursor-pointer transition hover:bg-slate-800/60' : ''}
            >
              {columns.map((c) => (
                <td key={c.key} className={`px-4 py-3 ${c.align === 'right' ? 'text-right' : ''}`}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const HelpTerm: React.FC<{ term: string; explanation: string }> = ({ term, explanation }) => {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center gap-1">
      <span>{term}</span>
      <button
        type="button"
        aria-label={`Qué significa ${term}`}
        onClick={() => setOpen((v) => !v)}
        className="text-slate-400 hover:text-orange-400"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
      {open && (
        <span className="absolute left-0 top-6 z-40 w-60 rounded-xl border border-[#334155] bg-[#0f172a] p-2.5 text-xs font-normal text-slate-200 shadow-2xl">
          {explanation}
        </span>
      )}
    </span>
  );
};
