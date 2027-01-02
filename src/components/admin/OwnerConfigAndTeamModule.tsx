import React, { useEffect, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { Archive, Check, Plus, Shield, Users } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { saveCreditConfig, updateUserRole } from '../../services/firestoreService';
import type { AuditLog, GymCreditConfig, UserProfile, UserRole } from '../../types';
import { SIMULATION_DEFAULT_RULE_VERSION, type CreditRuleVersion } from '../../../shared/albaCredit/types';
import { formatMoney, formatShortDate } from '../../utils/financeEngine';
import { Badge, Button, Card, Input, MoneyInput, Tabs } from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';

interface ServiceItem {
  id: string;
  name: string;
  priceUsd: number;
  modality: 'sesion' | 'semana' | 'mensualidad';
  active: boolean;
}

const PERMISSIONS_MATRIX = [
  { action: 'Ver su propio saldo y reportar pago', client: true, staff: false, owner: true },
  { action: 'Abrir/cerrar caja y registrar ventas', client: false, staff: true, owner: true },
  { action: 'Verificar comprobantes y validar KYC', client: false, staff: true, owner: true },
  { action: 'Aprobar créditos, prórrogas y condonaciones', client: false, staff: false, owner: true },
  { action: 'Reversar pagos, ver caja global y editar precios', client: false, staff: false, owner: true },
];

export const OwnerTeamModule: React.FC<{ users: UserProfile[]; auditLogs: AuditLog[] }> = ({ users, auditLogs }) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<'usuarios' | 'permisos' | 'actividad'>('usuarios');
  const [logSearch, setLogSearch] = useState('');

  const handleRoleChange = async (u: UserProfile, role: UserRole) => {
    if (!firebaseUser) return;
    try {
      await updateUserRole({
        targetUid: u.uid,
        newRole: role,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      toast.success('Rol actualizado', `${u.fullName} ahora es ${role.toUpperCase()}.`);
    } catch (err) {
      toast.error('No se pudo cambiar el rol', err instanceof Error ? err.message : '');
    }
  };

  const filteredLogs = auditLogs.filter((l) => {
    if (!logSearch.trim()) return true;
    const q = logSearch.toLowerCase();
    return l.action.toLowerCase().includes(q) || l.details.toLowerCase().includes(q) || l.actorEmail.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      <Tabs
        items={[
          { id: 'usuarios', label: 'Usuarios', badge: users.length },
          { id: 'permisos', label: 'Permisos' },
          { id: 'actividad', label: 'Actividad (Auditoría)', badge: auditLogs.length },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'usuarios' && (
        <div className="space-y-2.5">
          {users.map((u) => (
            <Card key={u.uid} className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <p className="text-sm font-extrabold text-white">{u.fullName}</p>
                <p className="text-[#94a3b8]">{u.email} · {u.idNumber}</p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={u.role}
                  disabled={u.uid === firebaseUser?.uid}
                  onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                  className="min-h-[40px] rounded-xl border border-[#334155] bg-[#090b10] px-3 text-xs font-bold text-white disabled:opacity-50"
                >
                  <option value="client">Cliente</option>
                  <option value="staff">Encargado (Staff)</option>
                  <option value="owner">Dueño (Owner)</option>
                </select>
              </div>
            </Card>
          ))}
        </div>
      )}

      {tab === 'permisos' && (
        <Card className="overflow-x-auto">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-white">
            <Shield className="h-4 w-4 text-orange-400" />
            Matriz de permisos validada en servidor
          </h3>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#1e293b] text-[#94a3b8]">
                <th className="pb-2">Acción</th>
                <th className="pb-2 text-center">Cliente</th>
                <th className="pb-2 text-center">Encargado</th>
                <th className="pb-2 text-center">Dueño</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e293b]/70">
              {PERMISSIONS_MATRIX.map((row) => (
                <tr key={row.action}>
                  <td className="py-2.5 text-slate-200">{row.action}</td>
                  <td className="py-2.5 text-center">{row.client ? <Check className="mx-auto h-4 w-4 text-emerald-400" /> : '—'}</td>
                  <td className="py-2.5 text-center">{row.staff ? <Check className="mx-auto h-4 w-4 text-emerald-400" /> : '—'}</td>
                  <td className="py-2.5 text-center">{row.owner ? <Check className="mx-auto h-4 w-4 text-emerald-400" /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'actividad' && (
        <div className="space-y-3">
          <Input placeholder="Filtrar por acción, correo o detalle..." value={logSearch} onChange={(e) => setLogSearch(e.target.value)} />
          <div className="space-y-2">
            {filteredLogs.slice(0, 40).map((l) => (
              <Card key={l.id} className="text-xs">
                <div className="flex items-center justify-between">
                  <Badge tone="info">{l.action}</Badge>
                  <span className="text-[#94a3b8]">{formatShortDate(l.createdAt)}</span>
                </div>
                <p className="mt-1.5 text-white">{l.details}</p>
                <p className="mt-0.5 text-[11px] text-[#94a3b8]">Por: {l.actorEmail}</p>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const OwnerConfigModule: React.FC<{
  creditConfig: GymCreditConfig;
  onOpenBanks?: () => void;
}> = ({ creditConfig, onOpenBanks }) => {
  const { firebaseUser } = useAuth();
  const toast = useToast();

  const [services, setServices] = useState<ServiceItem[]>([]);
  const [svcName, setSvcName] = useState('');
  const [svcPrice, setSvcPrice] = useState('');
  const [svcModality, setSvcModality] = useState<'sesion' | 'semana' | 'mensualidad'>('sesion');

  const [localCredit, setLocalCredit] = useState<GymCreditConfig>(creditConfig);
  const [dirtyCredit, setDirtyCredit] = useState(false);
  const [ruleForm, setRuleForm] = useState<CreditRuleVersion>(SIMULATION_DEFAULT_RULE_VERSION);
  const [dirtyRule, setDirtyRule] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLocalCredit(creditConfig);
    setDirtyCredit(false);
  }, [creditConfig]);

  useEffect(() => {
    const unsub1 = onSnapshot(
      collection(db, 'service_catalog'),
      (snap) => {
        setServices(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ServiceItem, 'id'>) })));
      },
      () => {}
    );
    const unsub2 = onSnapshot(
      doc(db, 'credit_rule_versions', 'active'),
      (snap) => {
        if (snap.exists()) {
          setRuleForm({ ...SIMULATION_DEFAULT_RULE_VERSION, ...(snap.data() as CreditRuleVersion) });
          setDirtyRule(false);
        }
      },
      () => {}
    );
    return () => {
      unsub1();
      unsub2();
    };
  }, []);

  const handleSaveRuleVersion = async () => {
    if (!firebaseUser) return;
    setSaving(true);
    try {
      await setDoc(doc(db, 'credit_rule_versions', 'active'), {
        ...ruleForm,
        updatedBy: firebaseUser.uid,
        updatedAt: new Date().toISOString(),
      });
      setDirtyRule(false);
      toast.success('Reglas de Bono y niveles guardadas');
    } catch (err) {
      toast.error('Error guardando Bono y niveles', err instanceof Error ? err.message : '');
    } finally {
      setSaving(false);
    }
  };

  const handleAddService = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = Number(svcPrice);
    if (!svcName.trim() || !Number.isFinite(price) || price <= 0) {
      toast.warning('Indica nombre y precio válido en USD');
      return;
    }
    setSaving(true);
    try {
      await addDoc(collection(db, 'service_catalog'), {
        name: svcName.trim(),
        priceUsd: price,
        modality: svcModality,
        active: true,
        updatedBy: firebaseUser?.uid || '',
        updatedAt: new Date().toISOString(),
      });
      setSvcName('');
      setSvcPrice('');
      toast.success('Servicio agregado al catálogo');
    } catch (err) {
      toast.error('Error guardando servicio', err instanceof Error ? err.message : '');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCreditCfg = async () => {
    setSaving(true);
    try {
      await saveCreditConfig(
        { ...localCredit, updatedAt: new Date().toISOString() },
        firebaseUser?.uid || '',
        firebaseUser?.email || ''
      );
      setDirtyCredit(false);
      toast.success('Reglas de crédito y mora guardadas');
    } catch (err) {
      toast.error('Error guardando configuración', err instanceof Error ? err.message : '');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {/* Editable Services & Prices Catalog */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-extrabold text-white">Servicios y precios (Catálogo POS)</h3>
            <p className="text-xs text-[#94a3b8]">Los encargados venden solo con los precios fijados aquí.</p>
          </div>
          <Badge tone="info">{services.filter((s) => s.active).length} activos</Badge>
        </div>

        <form onSubmit={handleAddService} className="grid gap-2.5 sm:grid-cols-3">
          <Input placeholder="Ej. Día de prueba" value={svcName} onChange={(e) => setSvcName(e.target.value)} />
          <MoneyInput label="" value={svcPrice} onChange={setSvcPrice} placeholder="Precio USD" />
          <select
            value={svcModality}
            onChange={(e) => setSvcModality(e.target.value as 'sesion' | 'semana' | 'mensualidad')}
            className="min-h-[48px] rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-xs text-white"
          >
            <option value="sesion">Sesión</option>
            <option value="semana">Semana</option>
            <option value="mensualidad">Mensualidad</option>
          </select>
          <Button type="submit" variant="primary" size="sm" loading={saving} className="sm:col-span-3">
            <Plus className="h-4 w-4" />
            <span>Agregar servicio</span>
          </Button>
        </form>

        <div className="space-y-2">
          {services.map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-xs">
              <div>
                <p className={`font-bold ${s.active ? 'text-white' : 'line-through text-slate-500'}`}>{s.name}</p>
                <p className="text-[#94a3b8] tabular-nums">{formatMoney(s.priceUsd)} · {s.modality}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await updateDoc(doc(db, 'service_catalog', s.id), { active: !s.active, updatedAt: new Date().toISOString() });
                  toast.info(s.active ? 'Servicio archivado' : 'Servicio reactivado');
                }}
              >
                <Archive className="h-3.5 w-3.5" />
                <span>{s.active ? 'Archivar' : 'Activar'}</span>
              </Button>
            </div>
          ))}
        </div>
      </Card>

      {/* Credit & Delinquency Settings Card */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-extrabold text-white">Crédito global y mora</h3>
            <p className="text-xs text-[#94a3b8]">Controla el tope máximo del gimnasio y días de gracia.</p>
          </div>
          {dirtyCredit && <Badge tone="warning">Cambios sin guardar</Badge>}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Ingreso mensual promedio (USD)"
            type="number"
            value={String(localCredit.avgMonthlyIncome)}
            onChange={(e) => {
              setLocalCredit({ ...localCredit, avgMonthlyIncome: Number(e.target.value) || 0 });
              setDirtyCredit(true);
            }}
          />
          <Input
            label="Tope global de crédito (%)"
            type="number"
            value={String(localCredit.globalCreditPercent)}
            onChange={(e) => {
              setLocalCredit({ ...localCredit, globalCreditPercent: Number(e.target.value) || 10 });
              setDirtyCredit(true);
            }}
          />
          <Input
            label="Días de gracia"
            type="number"
            value={String(localCredit.graceDays)}
            onChange={(e) => {
              setLocalCredit({ ...localCredit, graceDays: Number(e.target.value) || 3 });
              setDirtyCredit(true);
            }}
          />
          <Input
            label="Cargo único de mora (USD)"
            type="number"
            step="0.1"
            value={String(localCredit.lateFeeAmount)}
            onChange={(e) => {
              setLocalCredit({ ...localCredit, lateFeeAmount: Number(e.target.value) || 0 });
              setDirtyCredit(true);
            }}
          />
        </div>

        <Button variant="primary" loading={saving} disabled={!dirtyCredit} onClick={handleSaveCreditCfg} className="w-full">
          Guardar configuración de crédito
        </Button>
      </Card>

      {/* Bono y niveles editables + Simulador "peor mes" */}
      <Card className="space-y-4 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-white">🎁 Bono y niveles (editables) y simulador «peor mes»</h3>
            <p className="text-xs text-[#94a3b8]">
              Bronce 0 pts · Plata 30 pts · Oro 100 pts · Platino 220 pts. Reintegro Platino: ${((ruleForm.platinumRegenCents ?? 900) / 100).toFixed(2)} al cumplir {Math.round((ruleForm.platinumRegenDays ?? 180) / 30)} meses y ${((ruleForm.platinumRegenMinPaidCents ?? 10800) / 100).toFixed(0)} pagados a tiempo sin atrasos.
            </p>
          </div>
          <Badge tone="success">
            Máx. {ruleForm.bonusMaxCoveragePercent ?? 50}% por pago · {ruleForm.monthlyBonusBudgetPercent ?? 10}% presupuesto mensual
          </Badge>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          {(['bronce', 'plata', 'oro', 'platino'] as const).map((tid) => (
            <Input
              key={tid}
              label={`Bono ${tid.toUpperCase()} (USD)`}
              type="number"
              step="1"
              value={String((ruleForm.tiers[tid].creditLimitCents || 0) / 100)}
              onChange={(e) => {
                const cents = Math.max(0, Math.round((Number(e.target.value) || 0) * 100));
                setRuleForm({
                  ...ruleForm,
                  tiers: {
                    ...ruleForm.tiers,
                    [tid]: { ...ruleForm.tiers[tid], creditLimitCents: cents },
                  },
                });
                setDirtyRule(true);
              }}
            />
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          {(['bronce', 'plata', 'oro', 'platino'] as const).map((tid) => {
            const fallbackPct = tid === 'bronce' ? 60 : tid === 'plata' ? 50 : tid === 'oro' ? 40 : 30;
            return (
              <Input
                key={`dp_${tid}`}
                label={`Inicial ${tid.toUpperCase()} (%)`}
                type="number"
                step="1"
                value={String(ruleForm.tiers[tid].downPaymentPercent ?? fallbackPct)}
                onChange={(e) => {
                  const pct = Math.min(95, Math.max(0, Math.round(Number(e.target.value) || 0)));
                  setRuleForm({
                    ...ruleForm,
                    tiers: {
                      ...ruleForm.tiers,
                      [tid]: { ...ruleForm.tiers[tid], downPaymentPercent: pct },
                    },
                  });
                  setDirtyRule(true);
                }}
              />
            );
          })}
        </div>

        <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <p className="text-xs font-extrabold text-white">Recargo sobre lo financiado (2 cuotas)</p>
            <span className="text-[11px] text-[#94a3b8]">1 cuota aplica exactamente la mitad · Sin fórmula de inflación</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            {(['bronce', 'plata', 'oro', 'platino'] as const).map((tid) => {
              const fallbackBps = tid === 'bronce' ? 1000 : tid === 'plata' ? 800 : tid === 'oro' ? 600 : 500;
              const currentPct = ((ruleForm.tiers[tid].financingFeeBps ?? fallbackBps) / 100);
              return (
                <Input
                  key={`fee_${tid}`}
                  label={`${tid.toUpperCase()} 2c (%) · 1c=${(currentPct / 2).toFixed(1)}%`}
                  type="number"
                  step="0.5"
                  value={String(currentPct)}
                  onChange={(e) => {
                    const pct = Math.min(50, Math.max(0, Number(e.target.value) || 0));
                    setRuleForm({
                      ...ruleForm,
                      tiers: {
                        ...ruleForm.tiers,
                        [tid]: { ...ruleForm.tiers[tid], financingFeeBps: Math.round(pct * 100) },
                      },
                    });
                    setDirtyRule(true);
                  }}
                />
              );
            })}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <Input
            label="Tope por pago (%)"
            type="number"
            value={String(ruleForm.bonusMaxCoveragePercent ?? 50)}
            onChange={(e) => {
              setRuleForm({ ...ruleForm, bonusMaxCoveragePercent: Math.min(100, Math.max(5, Number(e.target.value) || 50)) });
              setDirtyRule(true);
            }}
          />
          <Input
            label="Presupuesto mensual (%)"
            type="number"
            value={String(ruleForm.monthlyBonusBudgetPercent ?? 10)}
            onChange={(e) => {
              setRuleForm({ ...ruleForm, monthlyBonusBudgetPercent: Math.min(50, Math.max(1, Number(e.target.value) || 10)) });
              setDirtyRule(true);
            }}
          />
          <Input
            label="Presupuesto inicial sin historial ($)"
            type="number"
            value={String((ruleForm.initialMonthlyBonusBudgetCents ?? 3600) / 100)}
            onChange={(e) => {
              setRuleForm({ ...ruleForm, initialMonthlyBonusBudgetCents: Math.max(0, Math.round((Number(e.target.value) || 0) * 100)) });
              setDirtyRule(true);
            }}
          />
          <Input
            label="Reintegro Platino ($)"
            type="number"
            value={String((ruleForm.platinumRegenCents ?? 900) / 100)}
            onChange={(e) => {
              setRuleForm({ ...ruleForm, platinumRegenCents: Math.max(0, Math.round((Number(e.target.value) || 0) * 100)) });
              setDirtyRule(true);
            }}
          />
        </div>

        {(() => {
          const grossUsd = 20 * 18; // 20 Platino clients x $18 mensualidad
          const budgetPct = ruleForm.monthlyBonusBudgetPercent ?? 10;
          const maxBonusMonthUsd = (grossUsd * budgetPct) / 100;
          const minCashUsd = Math.max(0, grossUsd - maxBonusMonthUsd);
          return (
            <div className="grid gap-3 sm:grid-cols-3 text-xs tabular-nums">
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5">
                <p className="text-[#94a3b8]">Simulador peor mes (20 Platino × $18)</p>
                <p className="mt-1 text-lg font-extrabold text-white">${grossUsd.toFixed(2)} facturados</p>
              </div>
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5">
                <p className="text-amber-300">Tope presupuesto mensual ({budgetPct}%)</p>
                <p className="mt-1 text-lg font-extrabold text-white">${maxBonusMonthUsd.toFixed(2)} máximo en bonos</p>
              </div>
              <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
                <p className="text-emerald-300">Cobro mínimo garantizado en caja</p>
                <p className="mt-1 text-lg font-extrabold text-white">${minCashUsd.toFixed(2)} reales ({100 - budgetPct}%)</p>
              </div>
            </div>
          );
        })()}

        <Button variant="primary" loading={saving} disabled={!dirtyRule} onClick={handleSaveRuleVersion} className="w-full">
          Guardar Bono y niveles
        </Button>
      </Card>

      {/* Acceso directo Configuración -> Bancos */}
      <Card className="flex flex-wrap items-center justify-between gap-3 lg:col-span-2">
        <div>
          <h3 className="text-sm font-extrabold text-white">🏦 Bancos y Pago Móvil</h3>
          <p className="text-xs text-[#94a3b8]">
            Administra cuentas receptoras (Agregar, Editar, Activar/Desactivar y Ver como cliente) en Pagos y conciliación → Cuentas.
          </p>
        </div>
        {onOpenBanks && (
          <Button variant="secondary" size="sm" onClick={onOpenBanks}>
            Ir a Cuentas bancarias
          </Button>
        )}
      </Card>
    </div>
  );
};
