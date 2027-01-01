import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
}

interface ToastContextValue {
  toast: (item: Omit<ToastItem, 'id'>) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  warning: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((item: Omit<ToastItem, 'id'>) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setItems((prev) => [...prev.slice(-3), { ...item, id }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  const value: ToastContextValue = {
    toast,
    success: (title, description) => toast({ tone: 'success', title, description }),
    error: (title, description) => toast({ tone: 'error', title, description }),
    warning: (title, description) => toast({ tone: 'warning', title, description }),
    info: (title, description) => toast({ tone: 'info', title, description }),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed left-4 right-4 top-4 z-[70] mx-auto flex w-auto max-w-sm flex-col gap-2 sm:left-auto sm:right-4 sm:w-full"
      >
        {items.map((t) => {
          const styles: Record<ToastTone, string> = {
            success: 'border-emerald-500/40 bg-slate-900/95 text-emerald-100',
            error: 'border-rose-500/40 bg-slate-900/95 text-rose-100',
            warning: 'border-amber-500/40 bg-slate-900/95 text-amber-100',
            info: 'border-sky-500/40 bg-slate-900/95 text-sky-100',
          };
          const Icon =
            t.tone === 'success'
              ? CheckCircle2
              : t.tone === 'error'
                ? ShieldAlert
                : t.tone === 'warning'
                  ? AlertTriangle
                  : Info;
          const iconColor =
            t.tone === 'success'
              ? 'text-emerald-400'
              : t.tone === 'error'
                ? 'text-rose-400'
                : t.tone === 'warning'
                  ? 'text-amber-400'
                  : 'text-sky-400';

          return (
            <div
              key={t.id}
              role={t.tone === 'error' ? 'alert' : 'status'}
              className={`pointer-events-auto animate-alba-sheet flex items-start gap-3 rounded-2xl border p-3.5 shadow-2xl backdrop-blur-xl ${styles[t.tone]}`}
            >
              <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconColor}`} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold">{t.title}</p>
                {t.description && <p className="mt-0.5 text-xs text-slate-300">{t.description}</p>}
              </div>
              <button
                type="button"
                aria-label="Cerrar notificación"
                onClick={() => dismiss(t.id)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      toast: () => {},
      success: () => {},
      error: () => {},
      warning: () => {},
      info: () => {},
    };
  }
  return ctx;
}
