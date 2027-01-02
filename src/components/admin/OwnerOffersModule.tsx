import React, { useCallback, useEffect, useState } from 'react';
import {
  Copy,
  Edit3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Tag,
  Users,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Skeleton } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';
import {
  albaCreditApi,
  type AdminOfferDto,
  type OfferFormPayload,
} from '../../services/albaCreditClient';
import { formatShortDate } from '../../utils/financeEngine';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import type { UserProfile } from '../../types';

type OfferTab = 'activas' | 'programadas' | 'vencidas';

interface Props {
  clients: UserProfile[];
  prefillClient?: { uid: string; fullName: string } | null;
  onClearPrefill?: () => void;
}

const SERVICE_DEFAULTS: Record<'mensualidad' | 'semana' | 'sesion', { label: string; regularCents: number; days: number }> = {
  mensualidad: { label: 'Mensualidad', regularCents: 1800, days: 30 },
  semana: { label: 'Semana', regularCents: 500, days: 7 },
  sesion: { label: 'Sesión', regularCents: 150, days: 1 },
};

export const OwnerOffersModule: React.FC<Props> = ({ clients, prefillClient, onClearPrefill }) => {
  const toast = useToast();
  const [tab, setTab] = useState<OfferTab>('activas');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [serverToday, setServerToday] = useState('2027-01-02');
  const [offers, setOffers] = useState<AdminOfferDto[]>([]);

  // Create / Edit BottomSheet state
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [serviceModality, setServiceModality] = useState<'mensualidad' | 'semana' | 'sesion'>('mensualidad');
  const [priceUsdStr, setPriceUsdStr] = useState('14.00');
  const [durationDaysStr, setDurationDaysStr] = useState('30');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [audienceType, setAudienceType] = useState<'all' | 'tier' | 'clients'>('all');
  const [targetTierId, setTargetTierId] = useState<'bronce' | 'plata' | 'oro' | 'platino'>('bronce');
  const [targetClientIds, setTargetClientIds] = useState<string[]>([]);
  const [clientSearch, setClientSearch] = useState('');
  const [maxUsesStr, setMaxUsesStr] = useState('1');
  const [note, setNote] = useState('');

  const loadOffers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await albaCreditApi.getAdminOffers();
      setServerToday(res.serverTodayCaracas);
      setOffers(res.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las ofertas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOffers();
  }, [loadOffers]);

  const openNewForm = useCallback(
    (forClient?: { uid: string; fullName: string } | null) => {
      setEditingId(null);
      setName(forClient ? `Precio especial · ${forClient.fullName}` : '');
      setServiceModality('mensualidad');
      setPriceUsdStr('14.00');
      setDurationDaysStr('30');
      setStartDate(serverToday);
      setEndDate(serverToday);
      if (forClient) {
        setAudienceType('clients');
        setTargetClientIds([forClient.uid]);
      } else {
        setAudienceType('all');
        setTargetClientIds([]);
      }
      setTargetTierId('bronce');
      setMaxUsesStr('1');
      setNote('');
      setClientSearch('');
      setFormOpen(true);
    },
    [serverToday]
  );

  useEffect(() => {
    if (prefillClient) {
      openNewForm(prefillClient);
      onClearPrefill?.();
    }
  }, [prefillClient, openNewForm, onClearPrefill]);

  const openEditForm = (o: AdminOfferDto) => {
    setEditingId(o.id);
    setName(o.name);
    setServiceModality(o.serviceModality);
    setPriceUsdStr((o.specialPriceUsdCents / 100).toFixed(2));
    setDurationDaysStr(String(o.durationDays));
    setStartDate(o.startDate);
    setEndDate(o.endDate);
    setAudienceType(o.audienceType);
    setTargetTierId(o.targetTierId || 'bronce');
    setTargetClientIds(Array.isArray(o.targetClientIds) ? o.targetClientIds : []);
    setMaxUsesStr(String(o.maxUsesPerClient || 1));
    setNote(o.note || '');
    setClientSearch('');
    setFormOpen(true);
  };

  const handleSave = async () => {
    const priceCents = Math.round((Number(priceUsdStr) || 0) * 100);
    const durationDays = Math.max(1, Math.trunc(Number(durationDaysStr) || 1));
    const maxUsesPerClient = Math.max(1, Math.trunc(Number(maxUsesStr) || 1));

    if (name.trim().length < 2) {
      toast.error('Nombre obligatorio', 'Escribe un nombre para la oferta.');
      return;
    }
    if (priceCents <= 0) {
      toast.error('Precio inválido', 'Ingresa un precio especial mayor a $0.');
      return;
    }
    if (!startDate || !endDate || endDate < startDate) {
      toast.error('Fechas inválidas', 'La fecha fin debe ser igual o posterior al inicio.');
      return;
    }
    if (audienceType === 'clients' && targetClientIds.length === 0) {
      toast.error('Elige clientes', 'Selecciona al menos un cliente destinatario.');
      return;
    }

    const payload: OfferFormPayload = {
      name: name.trim(),
      serviceModality,
      specialPriceUsdCents: priceCents,
      durationDays,
      startDate,
      endDate,
      audienceType,
      targetTierId: audienceType === 'tier' ? targetTierId : null,
      targetClientIds: audienceType === 'clients' ? targetClientIds : [],
      maxUsesPerClient,
      note: note.trim(),
    };

    setSaving(true);
    try {
      if (editingId) {
        await albaCreditApi.updateOffer(editingId, payload);
        toast.success('Oferta actualizada');
      } else {
        await albaCreditApi.createOffer(payload);
        toast.success('Oferta creada');
      }
      setFormOpen(false);
      await loadOffers();
    } catch (err) {
      toast.error('No se pudo guardar', err instanceof Error ? err.message : '');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePause = async (o: AdminOfferDto) => {
    setBusyId(o.id);
    try {
      const res = await albaCreditApi.toggleOfferPause(o.id);
      toast.success(res.paused ? 'Oferta pausada' : 'Oferta reactivada');
      await loadOffers();
    } catch (err) {
      toast.error('Error', err instanceof Error ? err.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (o: AdminOfferDto) => {
    setBusyId(o.id);
    try {
      await albaCreditApi.duplicateOffer(o.id);
      toast.success('Oferta duplicada');
      await loadOffers();
    } catch (err) {
      toast.error('Error', err instanceof Error ? err.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const filteredOffers = offers.filter((o) => {
    const st = o.computedStatus || 'activa';
    if (tab === 'activas') return st === 'activa' || st === 'pausada';
    if (tab === 'programadas') return st === 'programada';
    return st === 'vencida';
  });

  const clientListOnly = clients.filter((c) => !c.role || c.role === 'client');
  const matchingClients = clientListOnly.filter((c) => {
    if (!clientSearch.trim()) return true;
    const q = clientSearch.toLowerCase();
    return (
      String(c.fullName || '').toLowerCase().includes(q) ||
      String(c.idNumber || '').toLowerCase().includes(q) ||
      String(c.phone || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
            <Tag className="h-4 w-4 text-[#f97316]" />
            Ofertas y precios especiales
          </h2>
          <p className="text-[11px] text-[#94a3b8]">
            Solo contado · No combinables con bono · 0,5 pts por $1 pagado
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="primary" onClick={() => openNewForm(null)}>
            <Plus className="h-4 w-4" />
            Nueva oferta
          </Button>
          <button
            type="button"
            onClick={loadOffers}
            aria-label="Actualizar ofertas"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#1e293b] bg-[#0f172a] text-[#94a3b8] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Tabs: Activas · Programadas · Vencidas */}
      <div className="grid grid-cols-3 gap-2">
        {(
          [
            { id: 'activas', label: 'Activas' },
            { id: 'programadas', label: 'Programadas' },
            { id: 'vencidas', label: 'Vencidas' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`min-h-[42px] rounded-xl border text-xs font-extrabold transition-colors duration-[250ms] ${
              tab === t.id
                ? 'border-[#f97316] bg-[#f97316] text-slate-950'
                : 'border-[#1e293b] bg-[#0f172a] text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? (
        <Card className="flex items-center justify-between gap-2 border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
          <span>{error}</span>
          <Button size="sm" variant="ghost" onClick={loadOffers}>
            Reintentar
          </Button>
        </Card>
      ) : loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[116px] rounded-[16px]" />
          ))}
        </div>
      ) : filteredOffers.length === 0 ? (
        <EmptyState
          title={`Sin ofertas ${tab}`}
          description="Crea una oferta para todos, un nivel o clientes específicos."
          actionLabel="+ Nueva oferta"
          onAction={() => openNewForm(null)}
        />
      ) : (
        <div className="space-y-3">
          {filteredOffers.map((o) => {
            const savings = Math.max(0, (o.regularPriceUsdCents || 0) - o.specialPriceUsdCents);
            const audienceLabel =
              o.audienceType === 'all'
                ? 'Todos los clientes'
                : o.audienceType === 'tier'
                  ? `Nivel ${(o.targetTierId || '').toUpperCase()}`
                  : `${(o.targetClientIds || []).length} cliente(s) elegido(s)`;
            const st = o.computedStatus || 'activa';
            return (
              <Card key={o.id} className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-sm font-extrabold text-white">{o.name}</h3>
                      <Badge
                        tone={
                          st === 'activa'
                            ? 'success'
                            : st === 'pausada'
                              ? 'warning'
                              : st === 'programada'
                                ? 'info'
                                : 'neutral'
                        }
                      >
                        {st === 'activa'
                          ? 'Activa'
                          : st === 'pausada'
                            ? 'Pausada'
                            : st === 'programada'
                              ? 'Programada'
                              : 'Vencida'}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#94a3b8]">
                      {SERVICE_DEFAULTS[o.serviceModality]?.label || o.serviceModality} · Activa{' '}
                      <strong className="text-white">{o.durationDays}d</strong> · {audienceLabel}
                    </p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="text-[11px] text-[#94a3b8] line-through">
                      {formatUsdCents(o.regularPriceUsdCents)}
                    </p>
                    <p className="text-lg font-extrabold text-[#f97316]">
                      {formatUsdCents(o.specialPriceUsdCents)}
                    </p>
                    {savings > 0 && (
                      <p className="text-[10px] font-bold text-emerald-400">
                        Ahorro {formatUsdCents(savings)}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2 text-[11px] text-[#94a3b8] tabular-nums">
                  <span>
                    Vigencia: {formatShortDate(o.startDate)} → {formatShortDate(o.endDate)}
                  </span>
                  <span className="flex items-center gap-1 font-bold text-white">
                    <Users className="h-3.5 w-3.5 text-[#f97316]" />
                    {o.totalUsesCount} uso{o.totalUsesCount === 1 ? '' : 's'} (máx. {o.maxUsesPerClient}/cli)
                  </span>
                </div>

                {o.note && <p className="text-[11px] text-slate-300">Nota: {o.note}</p>}

                <div className="grid grid-cols-3 gap-2">
                  <Button size="sm" variant="secondary" onClick={() => openEditForm(o)}>
                    <Edit3 className="h-3.5 w-3.5" />
                    Editar
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busyId === o.id}
                    onClick={() => handleTogglePause(o)}
                  >
                    {o.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    {o.paused ? 'Reanudar' : 'Pausar'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busyId === o.id}
                    onClick={() => handleDuplicate(o)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Duplicar
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Offer BottomSheet */}
      <BottomSheet
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingId ? 'Editar oferta' : 'Nueva oferta especial'}
      >
        <div className="space-y-3.5 text-xs">
          <Input
            label="Nombre de la oferta"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ej. Promo Enero / Precio estudiante"
          />

          <div className="grid grid-cols-3 gap-2">
            {(['mensualidad', 'semana', 'sesion'] as const).map((mod) => (
              <button
                key={mod}
                type="button"
                onClick={() => {
                  setServiceModality(mod);
                  setDurationDaysStr(String(SERVICE_DEFAULTS[mod].days));
                }}
                className={`min-h-[48px] rounded-xl border px-2 py-2 text-center font-bold transition-colors duration-[250ms] ${
                  serviceModality === mod
                    ? 'border-[#f97316] bg-orange-500/15 text-white'
                    : 'border-[#1e293b] bg-[#090b10] text-[#94a3b8]'
                }`}
              >
                <span className="block">{SERVICE_DEFAULTS[mod].label}</span>
                <span className="block text-[10px] text-orange-300">
                  {formatUsdCents(SERVICE_DEFAULTS[mod].regularCents)}
                </span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Input
              label="Precio especial (USD)"
              type="number"
              step="0.50"
              value={priceUsdStr}
              onChange={(e) => setPriceUsdStr(e.target.value)}
            />
            <Input
              label={serviceModality === 'sesion' ? 'Usos que activa' : 'Días que activa'}
              type="number"
              step="1"
              value={durationDaysStr}
              onChange={(e) => setDurationDaysStr(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Input
              label="Inicio"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <Input
              label="Fin"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <p className="font-bold text-slate-300">Para quién aplica</p>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'tier', label: 'Por nivel' },
                  { id: 'clients', label: 'Clientes' },
                ] as const
              ).map((aud) => (
                <button
                  key={aud.id}
                  type="button"
                  onClick={() => setAudienceType(aud.id)}
                  className={`min-h-[40px] rounded-xl border font-bold ${
                    audienceType === aud.id
                      ? 'border-[#f97316] bg-orange-500/15 text-orange-300'
                      : 'border-[#1e293b] bg-[#090b10] text-[#94a3b8]'
                  }`}
                >
                  {aud.label}
                </button>
              ))}
            </div>

            {audienceType === 'tier' && (
              <div className="grid grid-cols-4 gap-1.5">
                {(['bronce', 'plata', 'oro', 'platino'] as const).map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => setTargetTierId(tid)}
                    className={`min-h-[38px] rounded-xl border font-bold uppercase ${
                      targetTierId === tid
                        ? 'border-[#f97316] bg-[#f97316] text-slate-950'
                        : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                    }`}
                  >
                    {tid}
                  </button>
                ))}
              </div>
            )}

            {audienceType === 'clients' && (
              <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <input
                  type="search"
                  value={clientSearch}
                  onChange={(e) => setClientSearch(e.target.value)}
                  placeholder="Buscar cliente..."
                  className="h-9 w-full rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 text-xs text-white"
                />
                <div className="max-h-36 space-y-1 overflow-y-auto">
                  {matchingClients.slice(0, 30).map((c) => {
                    const checked = targetClientIds.includes(c.uid);
                    return (
                      <label
                        key={c.uid}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-[#0f172a]"
                      >
                        <span className="truncate text-white">{c.fullName || c.email}</span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setTargetClientIds((prev) =>
                              checked ? prev.filter((x) => x !== c.uid) : [...prev, c.uid]
                            )
                          }
                          className="h-4 w-4 accent-[#f97316]"
                        />
                      </label>
                    );
                  })}
                </div>
                <p className="text-[11px] text-[#94a3b8]">
                  Seleccionados: <strong className="text-white">{targetClientIds.length}</strong>
                </p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Input
              label="Usos por cliente"
              type="number"
              step="1"
              value={maxUsesStr}
              onChange={(e) => setMaxUsesStr(e.target.value)}
            />
            <Input
              label="Nota (opcional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ej. Solo este fin de semana"
            />
          </div>

          <Button variant="primary" loading={saving} onClick={handleSave} className="w-full">
            {editingId ? 'Guardar cambios' : 'Crear oferta'}
          </Button>
        </div>
      </BottomSheet>
    </div>
  );
};
