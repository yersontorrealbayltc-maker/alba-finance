import React, { useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import {
  Bell,
  BookOpen,
  ChevronRight,
  Coins,
  FileText,
  HelpCircle,
  Lock,
  MessageCircle,
  Phone,
  ShieldCheck,
  TrendingUp,
  User,
} from 'lucide-react';
import { db } from '../../firebase';
import type { UserProfile } from '../../types';
import type { CreditProfile, CreditRuleVersion, CreditTierId } from '../../../shared/albaCredit/types';
import { formatUsdCents } from '../../../shared/albaCredit/money';
import { Badge, Button, Card, Input } from '../ui/Primitives';
import { BottomSheet } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';

interface Props {
  profile: UserProfile;
  creditProfile: CreditProfile | null;
  ruleVersion: CreditRuleVersion;
  currentTierId: CreditTierId;
  onReplayTutorial: () => void;
  onSwitchAccount: () => void;
}

type SectionId =
  | 'datos'
  | 'contacto'
  | 'identidad'
  | 'historial'
  | 'notificaciones'
  | 'moneda'
  | 'seguridad'
  | 'documentos'
  | 'ayuda';

export const ClientProfileSections: React.FC<Props> = ({
  profile,
  creditProfile,
  ruleVersion,
  currentTierId,
  onReplayTutorial,
  onSwitchAccount,
}) => {
  const toast = useToast();
  const [openSection, setOpenSection] = useState<SectionId | null>(null);
  const [phoneInput, setPhoneInput] = useState(profile.phone);
  const [saving, setSaving] = useState(false);

  const items: { id: SectionId; label: string; sub: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'datos', label: 'Mis datos', sub: profile.fullName, icon: User },
    { id: 'contacto', label: 'Contacto', sub: `${profile.phone} · ${profile.email}`, icon: Phone },
    { id: 'identidad', label: 'Identidad (KYC)', sub: `Estado: ${profile.verificationStatus.toUpperCase()}`, icon: ShieldCheck },
    { id: 'historial', label: 'Historial financiero', sub: `${creditProfile?.punctualPayments ?? 0} pagos puntuales · Nivel ${currentTierId.toUpperCase()}`, icon: TrendingUp },
    { id: 'notificaciones', label: 'Notificaciones', sub: 'Avisos de vencimiento y pagos', icon: Bell },
    { id: 'moneda', label: 'Moneda y BCV', sub: 'USD principal · Bs a tasa oficial BCV', icon: Coins },
    { id: 'seguridad', label: 'Seguridad', sub: 'Acceso con Google · Cambiar cuenta', icon: Lock },
    { id: 'documentos', label: 'Documentos', sub: 'Condiciones de Alba Credit', icon: FileText },
    { id: 'ayuda', label: 'Ayuda', sub: 'Tutorial rápido y WhatsApp', icon: HelpCircle },
  ];

  const handleSavePhone = async () => {
    if (phoneInput.trim().length < 7) {
      toast.warning('Ingresa un número de WhatsApp válido');
      return;
    }
    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', profile.uid), {
        phone: phoneInput.trim(),
        updatedAt: new Date().toISOString(),
      });
      toast.success('Contacto actualizado');
      setOpenSection(null);
    } catch {
      toast.error('No se pudo actualizar tu teléfono');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <Card className="divide-y divide-[#1e293b] p-0 overflow-hidden">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setOpenSection(item.id)}
              className="flex min-h-[60px] w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-slate-800/50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-800/80 text-orange-400">
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-white">{item.label}</p>
                  <p className="truncate text-xs text-[#94a3b8]">{item.sub}</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
            </button>
          );
        })}
      </Card>

      <BottomSheet
        open={openSection !== null}
        onClose={() => setOpenSection(null)}
        title={items.find((i) => i.id === openSection)?.label || 'Detalle'}
      >
        {openSection === 'datos' && (
          <div className="space-y-3 text-sm">
            <p className="text-[#94a3b8]">Nombre verificado: <strong className="text-white">{profile.fullName}</strong></p>
            <p className="text-[#94a3b8]">Cédula: <strong className="text-white">{profile.idNumber}</strong></p>
            <p className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3 text-xs text-[#94a3b8]">
              Tu nombre y cédula verificados solo pueden cambiarse mediante solicitud presencial o por WhatsApp con administración.
            </p>
          </div>
        )}

        {openSection === 'contacto' && (
          <div className="space-y-4">
            <Input label="WhatsApp / Teléfono" value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)} />
            <Input label="Correo electrónico" value={profile.email} disabled />
            <Button variant="primary" loading={saving} onClick={handleSavePhone} className="w-full">
              Guardar cambios
            </Button>
          </div>
        )}

        {openSection === 'identidad' && (
          <div className="space-y-3 text-sm">
            <Badge tone={profile.verificationStatus === 'aprobado' ? 'success' : profile.verificationStatus === 'rechazado' ? 'danger' : 'warning'}>
              {profile.verificationStatus.toUpperCase()}
            </Badge>
            <p className="text-xs text-[#94a3b8]">
              Tu verificación de identidad protege tu cupo y evita suplantaciones dentro de Alba Fitness.
            </p>
          </div>
        )}

        {openSection === 'historial' && (
          <div className="space-y-3 text-sm tabular-nums">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-xs text-[#94a3b8]">Nivel actual</p>
                <p className="text-base font-extrabold text-orange-300 uppercase">{currentTierId}</p>
              </div>
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-xs text-[#94a3b8]">Puntos</p>
                <p className="text-base font-extrabold text-white">{creditProfile?.points ?? 0}</p>
              </div>
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-xs text-[#94a3b8]">Pagos puntuales</p>
                <p className="text-base font-extrabold text-emerald-400">{creditProfile?.punctualPayments ?? 0}</p>
              </div>
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                <p className="text-xs text-[#94a3b8]">Créditos completados</p>
                <p className="text-base font-extrabold text-white">{creditProfile?.completedCredits ?? 0}</p>
              </div>
            </div>
            <p className="text-xs text-[#94a3b8]">
              Cupo máximo actual: <strong className="text-white">{formatUsdCents(creditProfile?.creditLimitCents ?? ruleVersion.tiers[currentTierId].creditLimitCents)}</strong>
            </p>
          </div>
        )}

        {openSection === 'notificaciones' && (
          <div className="space-y-2 text-xs text-slate-300">
            <p>Recibes avisos automáticos en la campana superior cuando:</p>
            <ul className="list-disc space-y-1 pl-5 text-[#94a3b8]">
              <li>Faltan 3 días o 1 día para tu cuota.</li>
              <li>Tu cuota vence hoy o presenta retraso.</li>
              <li>Un pago reportado es confirmado o rechazado.</li>
            </ul>
          </div>
        )}

        {openSection === 'moneda' && (
          <p className="text-xs text-slate-300">
            Todos los contratos se expresan en <strong>USD</strong> y el equivalente en <strong>Bolívares (VES)</strong> se muestra siempre debajo usando la última tasa oficial vigente del BCV.
          </p>
        )}

        {openSection === 'seguridad' && (
          <div className="space-y-3">
            <p className="text-xs text-[#94a3b8]">Tu cuenta está protegida con Google Sign-In y acceso privado a tus movimientos.</p>
            <Button variant="secondary" onClick={onSwitchAccount} className="w-full">
              Cambiar cuenta de Google
            </Button>
          </div>
        )}

        {openSection === 'documentos' && (
          <div className="space-y-2 text-xs text-slate-300">
            <p><strong>Versión de reglas vigente:</strong> {ruleVersion.versionId}</p>
            <p>Cada contrato que aceptes congela sus propias condiciones (precio, cuotas y fechas) y nunca cambia retroactivamente.</p>
          </div>
        )}

        {openSection === 'ayuda' && (
          <div className="space-y-3">
            <Button
              variant="primary"
              className="w-full"
              onClick={() => {
                setOpenSection(null);
                onReplayTutorial();
              }}
            >
              <BookOpen className="h-4 w-4" />
              <span>Ver tutorial de nuevo</span>
            </Button>
            <a
              href="https://wa.me/584120000000?text=Hola%20Alba%20Fitness%2C%20necesito%20ayuda%20con%20mi%20cuenta%20Alba%20Credit"
              target="_blank"
              rel="noopener noreferrer"
              className="press-scale flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[14px] border border-emerald-500/40 bg-emerald-500/15 text-sm font-bold text-emerald-200 hover:bg-emerald-500/25"
            >
              <MessageCircle className="h-4 w-4" />
              <span>Escribir por WhatsApp</span>
            </a>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
