import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  History,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Skeleton } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';
import { albaCreditApi } from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import type {
  GymClosedCalendarConfig,
  MembershipAdjustmentRecord,
} from '../../../shared/albaCredit/membershipEngine';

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
  onSpecialPrice?: (client: { uid: string; fullName: string }) => void;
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

const WEEKDAY_LABELS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

function sanitizeWhatsAppPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0') && digits.length === 11) return `58${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('4')) return `58${digits}`;
  return digits;
}

export const OwnerMembershipsSummaryWidget: React.FC<Props> = ({ onCollect, onSpecialPrice }) => {
  const toast = useToast();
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

  // Client detail + per-client +1/-1 day adjustment & history
  const [selectedClient, setSelectedClient] = useState<MembershipRow | null>(null);
  const [clientHistory, setClientHistory] = useState<MembershipAdjustmentRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustBusy, setAdjustBusy] = useState(false);

  // "Cerré el gym" modal + preview + undo
  const [closeGymOpen, setCloseGymOpen] = useState(false);
  const [closureDate, setClosureDate] = useState('');
  const [closureReason, setClosureReason] = useState('');
  const [closurePreview, setClosurePreview] = useState<{
    date: string;
    alreadyApplied: boolean;
    affectedCount: number;
  } | null>(null);
  const [closurePreviewLoading, setClosurePreviewLoading] = useState(false);
  const [closureSubmitting, setClosureSubmitting] = useState(false);
  const [closuresList, setClosuresList] = useState<
    Array<{
      id: string;
      date: string;
      reason: string;
      affectedCount: number;
      actorEmail: string;
      createdAt: string;
      undoneAt?: string | null;
    }>
  >([]);

  // Closed days calendar config modal
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarSaving, setCalendarSaving] = useState(false);
  const [defaultClosedDates, setDefaultClosedDates] = useState<Record<string, string>>({});
  const [calendarConfig, setCalendarConfig] = useState<GymClosedCalendarConfig>({
    extraClosedDates: [],
    removedDefaultClosedDates: [],
    weeklyClosedDays: [],
  });
  const [newExtraDate, setNewExtraDate] = useState('');

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await albaCreditApi.getMembershipAdminSummary();
      setSummary(res);
      setClosureDate((prev) => prev || res.date);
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

  // Load client adjustment history when opening detail sheet
  useEffect(() => {
    if (!selectedClient) {
      setClientHistory([]);
      setAdjustReason('');
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    albaCreditApi
      .getClientMembershipHistory(selectedClient.uid)
      .then((res) => {
        if (!cancelled) setClientHistory(res.adjustments || []);
      })
      .catch(() => {
        if (!cancelled) setClientHistory([]);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedClient?.uid]);

  // Load closure preview + closures list when "Cerré el gym" sheet is open
  const loadClosuresAndPreview = useCallback(async (targetDate: string) => {
    if (!targetDate) return;
    setClosurePreviewLoading(true);
    try {
      const [prevRes, listRes] = await Promise.all([
        albaCreditApi.previewGymClosure(targetDate),
        albaCreditApi.listGymClosures(),
      ]);
      setClosurePreview({
        date: prevRes.date,
        alreadyApplied: prevRes.alreadyApplied,
        affectedCount: prevRes.affectedCount,
      });
      setClosuresList(listRes.items || []);
    } catch {
      setClosurePreview(null);
    } finally {
      setClosurePreviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (closeGymOpen && closureDate) {
      loadClosuresAndPreview(closureDate);
    }
  }, [closeGymOpen, closureDate, loadClosuresAndPreview]);

  const openCalendarModal = async () => {
    setCalendarOpen(true);
    setCalendarLoading(true);
    try {
      const res = await albaCreditApi.getClosedCalendar();
      setDefaultClosedDates(res.defaultClosedDates || {});
      setCalendarConfig(res.config);
    } catch (err) {
      toast.error('Error cargando días cerrados', err instanceof Error ? err.message : '');
    } finally {
      setCalendarLoading(false);
    }
  };

  const handleSaveCalendar = async () => {
    setCalendarSaving(true);
    try {
      await albaCreditApi.updateClosedCalendar(calendarConfig);
      toast.success('Calendario de días cerrados guardado');
      setCalendarOpen(false);
      loadSummary();
    } catch (err) {
      toast.error('No se pudo guardar', err instanceof Error ? err.message : '');
    } finally {
      setCalendarSaving(false);
    }
  };

  const handleConfirmCloseGym = async () => {
    if (!closureDate || closureReason.trim().length < 3) {
      toast.error('Faltan datos', 'Indica la fecha y un motivo (mínimo 3 caracteres).');
      return;
    }
    setClosureSubmitting(true);
    try {
      const res = await albaCreditApi.closeGymForDate({
        date: closureDate,
        reason: closureReason.trim(),
      });
      toast.success('Cierre aplicado', `Se sumó +1 día a ${res.affectedCount} cliente(s) activos.`);
      setClosureReason('');
      await Promise.all([loadClosuresAndPreview(closureDate), loadSummary(), loadList()]);
    } catch (err) {
      toast.error('No se pudo aplicar cierre', err instanceof Error ? err.message : '');
    } finally {
      setClosureSubmitting(false);
    }
  };

  const handleUndoClosure = async (dateIso: string) => {
    setClosureSubmitting(true);
    try {
      const res = await albaCreditApi.undoGymClosure(dateIso);
      toast.success('Cierre deshecho', `Revertido en ${res.revertedCount} cliente(s).`);
      await Promise.all([loadClosuresAndPreview(closureDate), loadSummary(), loadList()]);
    } catch (err) {
      toast.error('No se pudo deshacer', err instanceof Error ? err.message : '');
    } finally {
      setClosureSubmitting(false);
    }
  };

  const handleAdjustClientDays = async (deltaDays: 1 | -1) => {
    if (!selectedClient) return;
    if (adjustReason.trim().length < 3) {
      toast.error('Motivo obligatorio', 'Escribe por qué sumas o restas 1 día.');
      return;
    }
    setAdjustBusy(true);
    try {
      const res = await albaCreditApi.adjustClientMembershipDays(selectedClient.uid, {
        deltaDays,
        reason: adjustReason.trim(),
      });
      toast.success(
        deltaDays > 0 ? '+1 día agregado' : '-1 día descontado',
        `Nueva fecha fin: ${res.snapshot.endDate ? formatShortDate(res.snapshot.endDate) : '—'}`
      );
      setAdjustReason('');
      setSelectedClient({
        ...selectedClient,
        endDate: res.snapshot.endDate,
        daysLeft: res.snapshot.daysLeft,
        totalDays: res.snapshot.totalOpenDays,
        membershipStatus: res.snapshot.status === 'activa' ? 'activa' : 'vencida',
      });
      setClientHistory((prev) => [res.adjustment, ...prev]);
      loadSummary();
      loadList();
    } catch (err) {
      toast.error('No se pudo ajustar', err instanceof Error ? err.message : '');
    } finally {
      setAdjustBusy(false);
    }
  };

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
    if (row.membershipStatus === 'vencida' || row.daysLeft <= 0) {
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-extrabold text-white">
            <Users className="h-4 w-4 text-[#f97316]" />
            Membresías y asistencia
          </h2>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCloseGymOpen(true)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-[#f97316]/60 bg-orange-500/15 px-2.5 py-1 text-[11px] font-extrabold text-orange-300 transition-colors duration-[250ms] hover:bg-orange-500/25"
            >
              <CalendarOff className="h-3.5 w-3.5" />
              Cerré el gym
            </button>
            <button
              type="button"
              onClick={openCalendarModal}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-[#1e293b] bg-[#090b10] px-2.5 py-1 text-[11px] font-bold text-[#94a3b8] transition-colors duration-[250ms] hover:text-white"
            >
              Días cerrados
            </button>
            <button
              type="button"
              onClick={loadSummary}
              aria-label="Actualizar membresías"
              className="inline-flex min-h-[34px] items-center justify-center rounded-xl border border-[#1e293b] bg-[#090b10] px-2 text-[#94a3b8] transition-colors duration-[250ms] hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${summaryLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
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

      {/* Client Detail BottomSheet: Cobrar, WhatsApp, +1/-1 día con motivo e Historial */}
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
                <span className="text-[#94a3b8]">Estado / Días abiertos</span>
                <div>{renderDaysBadge(selectedClient)}</div>
              </div>
              {selectedClient.endDate && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Fecha final</span>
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
                <strong className="uppercase text-white">
                  {selectedClient.tierId} · {selectedClient.gymAccessStatus === 'en_pausa' ? 'En pausa' : 'Al día'}
                </strong>
              </div>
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

            {onSpecialPrice && (
              <Button
                size="sm"
                variant="secondary"
                className="w-full border-orange-500/40 bg-orange-500/10 text-orange-200"
                onClick={() => {
                  const target = { uid: selectedClient.uid, fullName: selectedClient.fullName };
                  setSelectedClient(null);
                  setListOpen(false);
                  onSpecialPrice(target);
                }}
              >
                Precio especial para {selectedClient.fullName}
              </Button>
            )}

            {/* Owner manual +1 / -1 day adjustment */}
            {selectedClient.plan && selectedClient.plan !== 'sesion' && (
              <div className="space-y-2.5 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
                <p className="font-extrabold text-white">Ajustar días (solo dueño)</p>
                <Input
                  label="Motivo obligatorio"
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="Ej. Compensación por falla eléctrica"
                />
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={adjustBusy}
                    disabled={adjustReason.trim().length < 3}
                    onClick={() => handleAdjustClientDays(1)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    +1 día
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={adjustBusy}
                    disabled={adjustReason.trim().length < 3}
                    onClick={() => handleAdjustClientDays(-1)}
                  >
                    <Minus className="h-3.5 w-3.5" />
                    -1 día
                  </Button>
                </div>
              </div>
            )}

            {/* Adjustment History (who, when, how many, why) */}
            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
              <p className="flex items-center gap-1.5 font-extrabold text-white">
                <History className="h-3.5 w-3.5 text-[#f97316]" />
                Historial de ajustes
              </p>
              {historyLoading ? (
                <Skeleton className="h-12 rounded-xl" />
              ) : clientHistory.length === 0 ? (
                <p className="text-[11px] text-[#94a3b8]">Sin ajustes registrados.</p>
              ) : (
                <div className="max-h-44 space-y-1.5 overflow-y-auto">
                  {clientHistory.map((adj) => (
                    <div
                      key={adj.id}
                      className="rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 py-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className={adj.deltaDays > 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {adj.deltaDays > 0 ? `+${adj.deltaDays}` : adj.deltaDays} día(s)
                        </strong>
                        <span className="text-[#94a3b8]">
                          {adj.createdAt.slice(0, 10)} · {adj.actorEmail}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-200">{adj.reason}</p>
                      {adj.undoneAt && (
                        <Badge tone="neutral">Deshecho ({adj.undoneAt.slice(0, 10)})</Badge>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </BottomSheet>

      {/* "Cerré el gym" BottomSheet: preview count before confirming + Deshacer */}
      <BottomSheet
        open={closeGymOpen}
        onClose={() => setCloseGymOpen(false)}
        title="Cerré el gym (+1 día a activos)"
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-3 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
            <Input
              label="Fecha del cierre"
              type="date"
              value={closureDate}
              onChange={(e) => setClosureDate(e.target.value)}
            />
            <Input
              label="Motivo del cierre"
              value={closureReason}
              onChange={(e) => setClosureReason(e.target.value)}
              placeholder="Ej. Corte de luz / Mantenimiento de equipos"
            />

            {closurePreviewLoading ? (
              <Skeleton className="h-12 rounded-xl" />
            ) : closurePreview ? (
              closurePreview.alreadyApplied ? (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 font-bold text-rose-200">
                  ⚠️ La fecha {formatShortDate(closurePreview.date)} ya fue registrada. Una fecha no se suma dos veces.
                </div>
              ) : (
                <div className="rounded-xl border border-[#f97316]/50 bg-orange-500/10 p-3 text-orange-200">
                  Se sumará <strong>+1 día</strong> y se notificará a{' '}
                  <strong className="text-base text-white tabular-nums">{closurePreview.affectedCount}</strong>{' '}
                  cliente(s) activo(s) el {formatShortDate(closurePreview.date)}.
                </div>
              )
            ) : null}

            <Button
              variant="primary"
              loading={closureSubmitting}
              disabled={
                !closureDate ||
                closureReason.trim().length < 3 ||
                Boolean(closurePreview?.alreadyApplied)
              }
              onClick={handleConfirmCloseGym}
              className="w-full"
            >
              Confirmar cierre y sumar +1 día ({closurePreview?.affectedCount ?? 0} activos)
            </Button>
          </div>

          <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
            <p className="font-extrabold text-white">Cierres registrados</p>
            {closuresList.length === 0 ? (
              <p className="text-[11px] text-[#94a3b8]">Aún no has registrado cierres manuales.</p>
            ) : (
              <div className="max-h-48 space-y-2 overflow-y-auto">
                {closuresList.map((cl) => (
                  <div
                    key={cl.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-bold text-white">
                        {formatShortDate(cl.date)} · +{cl.affectedCount} clientes
                      </p>
                      <p className="truncate text-[11px] text-[#94a3b8]">{cl.reason}</p>
                    </div>
                    {cl.undoneAt ? (
                      <Badge tone="neutral">Deshecho</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={closureSubmitting}
                        onClick={() => handleUndoClosure(cl.date)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Deshacer
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </BottomSheet>

      {/* Closed Days Calendar Config BottomSheet */}
      <BottomSheet
        open={calendarOpen}
        onClose={() => setCalendarOpen(false)}
        title="Días cerrados del gimnasio"
      >
        {calendarLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
              <p className="font-extrabold text-white">Feriados automáticos (no consumen días)</p>
              <p className="text-[11px] text-[#94a3b8]">
                1 ene, 24/25/31 dic y Carnaval (calculado cada año desde Pascua). Toca uno para abrirlo o cerrarlo.
              </p>
              <div className="space-y-1.5">
                {Object.entries(defaultClosedDates).map(([iso, label]) => {
                  const isRemoved = calendarConfig.removedDefaultClosedDates.includes(iso);
                  return (
                    <button
                      key={iso}
                      type="button"
                      onClick={() =>
                        setCalendarConfig((prev) => ({
                          ...prev,
                          removedDefaultClosedDates: isRemoved
                            ? prev.removedDefaultClosedDates.filter((d) => d !== iso)
                            : [...prev.removedDefaultClosedDates, iso],
                        }))
                      }
                      className="flex w-full items-center justify-between rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 py-2 text-left"
                    >
                      <span className={isRemoved ? 'text-[#94a3b8] line-through' : 'font-bold text-white'}>
                        {formatShortDate(iso)} · {label}
                      </span>
                      <Badge tone={isRemoved ? 'neutral' : 'warning'}>
                        {isRemoved ? 'Abierto' : 'Cerrado'}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
              <p className="font-extrabold text-white">Cierre semanal (opcional, vacío por defecto)</p>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAY_LABELS.map((lbl, idx) => {
                  const active = calendarConfig.weeklyClosedDays.includes(idx);
                  return (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() =>
                        setCalendarConfig((prev) => ({
                          ...prev,
                          weeklyClosedDays: active
                            ? prev.weeklyClosedDays.filter((d) => d !== idx)
                            : [...prev.weeklyClosedDays, idx].sort((a, b) => a - b),
                        }))
                      }
                      className={`min-h-[38px] rounded-xl border text-[11px] font-bold transition-colors duration-[250ms] ${
                        active
                          ? 'border-[#f97316] bg-orange-500/20 text-orange-300'
                          : 'border-[#1e293b] bg-[#0f172a] text-[#94a3b8]'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
              <p className="font-extrabold text-white">Fechas especiales cerradas</p>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={newExtraDate}
                  onChange={(e) => setNewExtraDate(e.target.value)}
                  className="h-10 flex-1 rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 text-xs text-white"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!newExtraDate}
                  onClick={() => {
                    if (!newExtraDate) return;
                    setCalendarConfig((prev) => ({
                      ...prev,
                      extraClosedDates: Array.from(new Set([...prev.extraClosedDates, newExtraDate])).sort(),
                    }));
                    setNewExtraDate('');
                  }}
                >
                  Agregar
                </Button>
              </div>
              {calendarConfig.extraClosedDates.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {calendarConfig.extraClosedDates.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() =>
                        setCalendarConfig((prev) => ({
                          ...prev,
                          extraClosedDates: prev.extraClosedDates.filter((x) => x !== d),
                        }))
                      }
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200"
                    >
                      {formatShortDate(d)} ×
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Button variant="primary" loading={calendarSaving} onClick={handleSaveCalendar} className="w-full">
              Guardar días cerrados
            </Button>
          </div>
        )}
      </BottomSheet>
    </>
  );
};
