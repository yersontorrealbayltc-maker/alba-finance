import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  MessageCircle,
  RefreshCw,
  Search,
  Users,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Skeleton } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { albaCreditApi } from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';

type MembershipFilter = 'all' | 'active' | 'expiring_3d' | 'expired' | 'with_debt';

interface MembershipRow {
  uid: string;
  fullName: string;
  phone: string;
  idNumber: string;
  tierId: string;
  plan: 'mensualidad' | 'semana' | 'sesion' | null;
  endDate: string | null;
  totalDays: number;
  daysLeft: number | null;
  usesRemaining: number;
  membershipStatus: 'activa' | 'vencida' | 'sin_plan';
  debtUsdCents: number;
  overdueDays: number;
  gymAccessStatus: 'al_dia' | 'en_pausa';
}

interface Props {
  onCollect: (customerId: string) => void;
}

const PLAN_LABELS: Record<string, string> = {
  mensualidad: 'Mensualidad',
  semana: 'Semana',
  sesion: 'Sesión',
};

const FILTER_LABELS: Record<MembershipFilter, string> = {
  all: 'Todos',
  active: 'Activos',
  expiring_3d: 'Vencen ≤3d',
  expired: 'Vencidos',
  with_debt: 'Con deuda',
};

function sanitizeWhatsAppPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0') && digits.length === 11) return `58${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('4')) return `58${digits}`;
  return digits;
}

export const OwnerMembershipsSummaryWidget: React.FC<Props> = ({ onCollect }) => {
  const [summary, setSummary] = useState<{
    date: string;
    totalClients: number;
    active: number;
    expiringIn3Days: number;
    expired: number;
    withDebt: number;
  } | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [listOpen, setListOpen] = useState(false);
  const [filter, setFilter] = useState<MembershipFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listData, setListData] = useState<{
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    items: MembershipRow[];
  } | null>(null);

  const [selectedClient, setSelectedClient] = useState<MembershipRow | null>(null);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await albaCreditApi.getMembershipAdminSummary();
      setSummary(res);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'No se pudo cargar el resumen de membresías.');
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadList = useCallback(async () => {
    if (!listOpen) return;
    setListLoading(true);
    setListError(null);
    try {
      const res = await albaCreditApi.getMembershipAdminList({
        filter,
        q: debouncedSearch || undefined,
        page,
        pageSize: 20,
      });
      setListData(res);
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'No se pudo cargar la lista de clientes.');
    } finally {
      setListLoading(false);
    }
  }, [listOpen, filter, debouncedSearch, page]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const openFilteredList = (nextFilter: MembershipFilter) => {
    setFilter(nextFilter);
    setPage(1);
    setListOpen(true);
  };

  const renderDaysBadge = (row: MembershipRow) => {
    if (row.plan === 'sesion') {
      const ok = row.usesRemaining > 0;
      return (
        <Badge tone={ok ? 'success' : 'neutral'}>
          {ok ? `${row.usesRemaining} uso${row.usesRemaining === 1 ? '' : 's'}` : 'Usada'}
        </Badge>
      );
    }
    if (row.membershipStatus === 'sin_plan' || row.daysLeft === null) {
      return <Badge tone="neutral">Sin plan</Badge>;
    }
    if (row.membershipStatus === 'vencida' || row.daysLeft < 0) {
      return <Badge tone="danger">Vencida</Badge>;
    }
    if (row.daysLeft <= 2) {
      return <Badge tone="danger">{row.daysLeft}d</Badge>;
    }
    if (row.daysLeft <= 7) {
      return <Badge tone="warning">{row.daysLeft}d</Badge>;
    }
    return <Badge tone="success">{row.daysLeft}d</Badge>;
  };

  const openWhatsApp = (row: MembershipRow) => {
    const cleanPhone = sanitizeWhatsAppPhone(row.phone);
    if (!cleanPhone) return;
    const planText = row.plan ? PLAN_LABELS[row.plan] : 'tu membresía';
    const msg =
      row.debtUsdCents > 0
        ? `Hola ${row.fullName}, te saludamos de Alba Fitness. Te recordamos tu saldo pendiente de ${formatUsdCents(row.debtUsdCents)} para mantener al día ${planText}. ¡Te esperamos!`
        : row.daysLeft !== null && row.daysLeft <= 3
          ? `Hola ${row.fullName}, te saludamos de Alba Fitness. Tu ${planText} ${row.daysLeft <= 0 ? 'vence hoy' : `vence en ${row.daysLeft} día(s)`}. Puedes renovar de contado o con Alba Credit cuando gustes.`
          : `Hola ${row.fullName}, te saludamos de Alba Fitness. ¿Cómo vas con tus entrenamientos?`;
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
  };

  const counters = [
    {
      key: 'active' as const,
      label: 'Activos',
      value: summary?.active ?? 0,
      color: 'text-emerald-400',
      border: 'hover:border-emerald-400/60',
      icon: CheckCircle2,
    },
    {
      key: 'expiring_3d' as const,
      label: 'Vencen en 3 días',
      value: summary?.expiringIn3Days ?? 0,
      color: 'text-amber-400',
      border: 'hover:border-amber-400/60',
      icon: Clock,
    },
    {
      key: 'expired' as const,
      label: 'Vencidos',
      value: summary?.expired ?? 0,
      color: 'text-slate-300',
      border: 'hover:border-slate-400/60',
      icon: XCircle,
    },
    {
      key: 'with_debt' as const,
      label: 'Con deuda',
      value: summary?.withDebt ?? 0,
      color: 'text-rose-400',
      border: 'hover:border-rose-400/60',
      icon: AlertTriangle,
    },
  ];

  return (
    <>
      <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-extrabold text-white">
            <Users className="h-4 w-4 text-[#f97316]" />
            Membresías y asistencia
          </h2>
          <button
            type="button"
            onClick={loadSummary}
            className="inline-flex items-center gap-1 rounded-lg border border-[#1e293b] bg-[#090b10] px-2.5 py-1 text-[11px] font-bold text-[#94a3b8] transition-colors duration-[250ms] hover:text-white"
          >
            <RefreshCw className={`h-3 w-3 ${summaryLoading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        {summaryError ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
            <span>{summaryError}</span>
            <Button size="sm" variant="ghost" onClick={loadSummary}>
              Reintentar
            </Button>
          </div>
        ) : summaryLoading && !summary ? (
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[72px] rounded-2xl" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            {counters.map((c) => {
              const Icon = c.icon;
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => openFilteredList(c.key)}
                  className={`rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 text-left transition-colors duration-[250ms] ${c.border}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-semibold text-[#94a3b8]">{c.label}</span>
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${c.color}`} />
                  </div>
                  <p className={`mt-1 text-2xl font-extrabold tabular-nums ${c.color}`}>{c.value}</p>
                </button>
              );
            })}
          </div>
        )}
      </Card>

      {/* Paginated 20/page server-backed client list */}
      <BottomSheet
        open={listOpen}
        onClose={() => setListOpen(false)}
        title={`Clientes · ${FILTER_LABELS[filter]}`}
      >
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar nombre, cédula o teléfono..."
              className="h-11 w-full rounded-xl border border-[#1e293b] bg-[#090b10] pl-9 pr-3 text-xs text-white placeholder:text-[#94a3b8] focus:border-[#f97316] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
            {(['all', 'active', 'expiring_3d', 'expired', 'with_debt'] as const).map((fk) => (
              <button
                key={fk}
                type="button"
                onClick={() => {
                  setFilter(fk);
                  setPage(1);
                }}
                className={`min-h-[36px] rounded-xl border px-2 text-[11px] font-bold transition-colors duration-[250ms] ${
                  filter === fk
                    ? 'border-[#f97316] bg-orange-500/15 text-orange-300'
                    : 'border-[#1e293b] bg-[#090b10] text-[#94a3b8]'
                }`}
              >
                {FILTER_LABELS[fk]}
              </button>
            ))}
          </div>

          {listError ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-rose-200">
              <span>{listError}</span>
              <Button size="sm" variant="ghost" onClick={loadList}>
                Reintentar
              </Button>
            </div>
          ) : listLoading ? (
            <div className="space-y-2">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-[58px] rounded-xl" />
              ))}
            </div>
          ) : !listData || listData.items.length === 0 ? (
            <EmptyState
              title="Sin clientes en este filtro"
              description="Prueba cambiando el filtro o limpiando la búsqueda."
              actionLabel="Ver todos"
              onAction={() => {
                setFilter('all');
                setSearchInput('');
                setPage(1);
              }}
            />
          ) : (
            <div className="space-y-2">
              {listData.items.map((row) => (
                <button
                  key={row.uid}
                  type="button"
                  onClick={() => setSelectedClient(row)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2.5 text-left transition-colors duration-[250ms] hover:border-[#f97316]/60"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-extrabold text-white">{row.fullName}</p>
                    <p className="truncate text-[11px] text-[#94a3b8]">
                      {row.plan ? PLAN_LABELS[row.plan] : 'Sin plan'}
                      {row.endDate ? ` · Vence ${formatShortDate(row.endDate)}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 tabular-nums">
                    {renderDaysBadge(row)}
                    <span
                      className={`min-w-[54px] text-right text-xs font-extrabold ${
                        row.debtUsdCents > 0 ? 'text-rose-400' : 'text-emerald-400'
                      }`}
                    >
                      {formatUsdCents(row.debtUsdCents)}
                    </span>
                  </div>
                </button>
              ))}

              {/* Pagination controls (20 per page) */}
              <div className="flex items-center justify-between gap-2 pt-2 text-[11px] text-[#94a3b8] tabular-nums">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={listData.page <= 1 || listLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Anterior
                </Button>
                <span>
                  Pág. {listData.page} / {listData.totalPages} · {listData.total} clientes
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={listData.page >= listData.totalPages || listLoading}
                  onClick={() => setPage((p) => Math.min(listData.totalPages, p + 1))}
                >
                  Siguiente
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      </BottomSheet>

      {/* Client Detail BottomSheet with Cobrar & WhatsApp */}
      <BottomSheet
        open={Boolean(selectedClient)}
        onClose={() => setSelectedClient(null)}
        title={selectedClient ? selectedClient.fullName : 'Detalle del cliente'}
      >
        {selectedClient && (
          <div className="space-y-4 text-xs">
            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Plan actual</span>
                <strong className="text-white">
                  {selectedClient.plan ? PLAN_LABELS[selectedClient.plan] : 'Sin plan activo'}
                </strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Estado / Días</span>
                <div>{renderDaysBadge(selectedClient)}</div>
              </div>
              {selectedClient.endDate && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Vence</span>
                  <strong className="text-white">{formatShortDate(selectedClient.endDate)}</strong>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Deuda pendiente</span>
                <strong className={selectedClient.debtUsdCents > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                  {formatUsdCents(selectedClient.debtUsdCents)}
                </strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#94a3b8]">Nivel / Acceso</span>
                <strong className="text-white uppercase">
                  {selectedClient.tierId} · {selectedClient.gymAccessStatus === 'en_pausa' ? 'En pausa' : 'Al día'}
                </strong>
              </div>
              {selectedClient.phone && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Teléfono</span>
                  <strong className="text-white">{selectedClient.phone}</strong>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <Button
                variant="primary"
                onClick={() => {
                  const targetId = selectedClient.uid;
                  setSelectedClient(null);
                  setListOpen(false);
                  onCollect(targetId);
                }}
              >
                <CreditCard className="h-4 w-4" />
                Cobrar
              </Button>
              <Button
                variant="secondary"
                disabled={!sanitizeWhatsAppPhone(selectedClient.phone)}
                onClick={() => openWhatsApp(selectedClient)}
              >
                <MessageCircle className="h-4 w-4" />
                WhatsApp
              </Button>
            </div>
          </div>
        )}
      </BottomSheet>
    </>
  );
};
