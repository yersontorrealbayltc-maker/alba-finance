import React from 'react';
import { ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import { Button } from './Primitives';

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, children }) => {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-alba-sheet max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-[20px] border border-[#334155] bg-[#0f172a] p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="text-base font-extrabold text-[#f1f5f9]">{title}</h3>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export const BottomSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, children }) => {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-alba-sheet max-h-[88vh] w-full overflow-y-auto rounded-t-[24px] border border-[#334155] bg-[#0f172a] p-5 shadow-2xl md:max-w-xl md:rounded-[20px]"
      >
        <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-slate-700 md:hidden" />
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="text-base font-extrabold text-[#f1f5f9]">{title}</h3>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export const Drawer: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, children }) => {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-alba-drawer h-full w-full max-w-xl overflow-y-auto border-l border-[#334155] bg-[#0f172a] p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="text-base font-extrabold text-[#f1f5f9]">{title}</h3>
          <button
            type="button"
            aria-label="Cerrar panel"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export interface BottomNavItem<T extends string> {
  id: T;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  elevated?: boolean;
  dot?: boolean;
}

export function BottomNav<T extends string>({
  items,
  active,
  onChange,
}: {
  items: BottomNavItem<T>[];
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <nav
      aria-label="Navegación inferior"
      className="fixed bottom-0 left-0 right-0 z-40 grid grid-cols-5 items-end border-t border-[#1e293b] bg-[#090b10]/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl md:hidden"
    >
      {items.slice(0, 5).map((item) => {
        const isActive = item.id === active;
        const Icon = item.icon;
        if (item.elevated) {
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChange(item.id)}
              className="press-scale relative -mt-5 flex flex-col items-center gap-1"
            >
              <span className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#f97316] to-[#d97706] text-slate-950 shadow-lg shadow-orange-500/30">
                <Icon className="h-5 w-5" />
                {item.dot && (
                  <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-[#090b10] bg-rose-500" />
                )}
              </span>
              <span className={`text-[11px] font-bold ${isActive ? 'text-orange-400' : 'text-slate-300'}`}>
                {item.label}
              </span>
            </button>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={`press-scale relative flex flex-col items-center gap-1 py-1 text-[11px] font-bold ${
              isActive ? 'text-[#f97316]' : 'text-[#94a3b8]'
            }`}
          >
            <Icon className="h-5 w-5" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

export interface SidebarGroup<T extends string> {
  label: string;
  items: {
    id: T;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }[];
}

export function Sidebar<T extends string>({
  groups,
  active,
  onChange,
  collapsed,
  onToggleCollapse,
}: {
  groups: SidebarGroup<T>[];
  active: T;
  onChange: (id: T) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  return (
    <aside
      aria-label="Menú lateral de administración"
      className={`hidden shrink-0 flex-col border-r border-[#1e293b] bg-[#0f172a]/70 p-3 transition-all md:flex ${
        collapsed ? 'w-[76px]' : 'w-60'
      }`}
    >
      <div className="mb-3 flex justify-end">
        <button
          type="button"
          aria-label={collapsed ? 'Expandir menú' : 'Colapsar menú'}
          onClick={onToggleCollapse}
          className="rounded-xl border border-[#1e293b] p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
      </div>
      <div className="space-y-4">
        {groups.map((g) => (
          <div key={g.label} className="space-y-1">
            {!collapsed && (
              <p className="px-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">{g.label}</p>
            )}
            {g.items.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === active;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={collapsed ? item.label : undefined}
                  onClick={() => onChange(item.id)}
                  className={`press-scale flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 text-xs font-bold transition ${
                    isActive
                      ? 'bg-[#f97316] text-slate-950 shadow-md shadow-orange-500/20'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="h-4 w-4 shrink-0" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!collapsed && item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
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
        ))}
      </div>
    </aside>
  );
}

export interface CoachStep {
  title: string;
  body: string;
  highlight?: string;
}

export const CoachMark: React.FC<{
  open: boolean;
  steps: CoachStep[];
  onFinish: () => void;
}> = ({ open, steps, onFinish }) => {
  const [idx, setIdx] = React.useState(0);
  if (!open || steps.length === 0) return null;
  const step = steps[idx] || steps[0];
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tutorial rápido"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="animate-alba-sheet w-full max-w-md space-y-4 rounded-[20px] border border-orange-500/40 bg-[#0f172a] p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/15 px-3 py-1 text-xs font-bold text-orange-300">
            <Sparkles className="h-3.5 w-3.5" />
            Paso {idx + 1} de {steps.length}
          </span>
          <button
            type="button"
            onClick={() => {
              setIdx(0);
              onFinish();
            }}
            className="text-xs font-semibold text-slate-400 hover:text-white"
          >
            Saltar
          </button>
        </div>
        <div>
          <h3 className="text-lg font-extrabold text-white">{step.title}</h3>
          <p className="mt-1.5 text-sm text-slate-300">{step.body}</p>
          {step.highlight && (
            <p className="mt-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-xs text-orange-300">
              {step.highlight}
            </p>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={idx === 0}
            onClick={() => setIdx((i) => Math.max(0, i - 1))}
          >
            Atrás
          </Button>
          {idx < steps.length - 1 ? (
            <Button variant="primary" size="sm" onClick={() => setIdx((i) => i + 1)}>
              Siguiente
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setIdx(0);
                onFinish();
              }}
            >
              Entendido
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
