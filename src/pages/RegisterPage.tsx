import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Camera, CheckCircle2, Clock, RefreshCw, ShieldAlert, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { registerClientKyc } from '../services/firestoreService';
import { compressImageToDataUrl } from '../utils/financeEngine';
import { Badge, Button, Card, Input, Skeleton, Stepper } from '../components/ui/Primitives';
import { useToast } from '../components/ui/ToastProvider';

const DRAFT_KEY = 'alba_register_draft_safe_v1';
const STEPS = ['Tus datos', 'Contacto', 'Selfie', 'Condiciones'];

export const RegisterPage: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [step, setStep] = useState(0);
  const [fullName, setFullName] = useState('');
  const [idNumber, setIdNumber] = useState(''); // NEVER stored in draft
  const [birthDate, setBirthDate] = useState('');
  const [phone, setPhone] = useState('');
  const [selfieDataUrl, setSelfieDataUrl] = useState(''); // NEVER stored in draft
  const [termsAccepted, setTermsAccepted] = useState(false);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [editingRejected, setEditingRejected] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Restore non-sensitive draft (NEVER photo or ID number)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { fullName?: string; phone?: string; birthDate?: string };
        if (parsed.fullName) setFullName(parsed.fullName);
        if (parsed.phone) setPhone(parsed.phone);
        if (parsed.birthDate) setBirthDate(parsed.birthDate);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (firebaseUser?.displayName && !fullName) {
      setFullName(firebaseUser.displayName);
    }
  }, [firebaseUser, fullName]);

  useEffect(() => {
    try {
      // Strictly exclude idNumber and selfieDataUrl from browser storage
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ fullName, phone, birthDate }));
    } catch {
      // ignore
    }
  }, [fullName, phone, birthDate]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  if (loading) {
    return (
      <main className="mx-auto max-w-lg space-y-4 px-4 py-10">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  }

  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
  if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;

  // Post-submission KYC status screen
  if (profile && !editingRejected) {
    if (profile.verificationStatus === 'aprobado') {
      return <Navigate to="/mi-credito" replace />;
    }
    const isRejected = profile.verificationStatus === 'rechazado';
    return (
      <main className="mx-auto max-w-lg px-4 py-10">
        <Card className="space-y-5 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-500/15 text-orange-400">
            {isRejected ? <ShieldAlert className="h-7 w-7 text-rose-400" /> : <Clock className="h-7 w-7 text-amber-400" />}
          </div>
          <div className="space-y-1.5">
            <Badge tone={isRejected ? 'danger' : 'warning'}>
              {isRejected ? 'Verificación rechazada' : 'En revisión'}
            </Badge>
            <h1 className="text-xl font-extrabold text-white">
              {isRejected ? 'Necesitamos corregir tu verificación' : 'Recibimos tu solicitud'}
            </h1>
            <p className="text-sm text-[#94a3b8]">
              {isRejected
                ? 'Un encargado revisó tus datos y pidió volver a enviar tu verificación.'
                : 'Un encargado de Alba Fitness validará tu identidad pronto. Ya puedes consultar tu cuenta.'}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            {isRejected ? (
              <Button variant="primary" onClick={() => setEditingRejected(true)}>
                Corregir datos
              </Button>
            ) : (
              <Button variant="primary" onClick={() => navigate('/mi-credito')}>
                Ir a mi cuenta
              </Button>
            )}
          </div>
        </Card>
      </main>
    );
  }

  const startCamera = async () => {
    setFieldError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setFieldError('No pudimos abrir la cámara. Puedes subir una foto desde tu galería.');
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    const maxW = 540;
    const scale = Math.min(1, maxW / (video.videoWidth || maxW));
    canvas.width = Math.round((video.videoWidth || 540) * scale);
    canvas.height = Math.round((video.videoHeight || 540) * scale);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      setSelfieDataUrl(canvas.toDataURL('image/jpeg', 0.72));
    }
    stopCamera();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file, 540, 0.72);
      setSelfieDataUrl(dataUrl);
      setFieldError(null);
    } catch {
      setFieldError('No se pudo procesar la foto seleccionada.');
    }
  };

  const handleNext = () => {
    setFieldError(null);
    if (step === 0) {
      if (fullName.trim().length < 3) {
        setFieldError('Ingresa tu nombre y apellido completo.');
        return;
      }
      if (idNumber.trim().length < 5) {
        setFieldError('Ingresa tu número de cédula o identificación.');
        return;
      }
    }
    if (step === 1) {
      if (phone.trim().length < 7) {
        setFieldError('Ingresa un número de WhatsApp válido.');
        return;
      }
    }
    if (step === 2) {
      if (!selfieDataUrl) {
        setFieldError('Toma o sube una selfie clara de tu rostro para continuar.');
        return;
      }
    }
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  const handleSubmit = async () => {
    if (!termsAccepted) {
      setFieldError('Debes aceptar las condiciones para enviar tu verificación.');
      return;
    }
    setSubmitting(true);
    setFieldError(null);
    try {
      await registerClientKyc({
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        fullName: fullName.trim(),
        phone: phone.trim(),
        idNumber: idNumber.trim(),
        selfieDataUrl,
      });
      sessionStorage.removeItem(DRAFT_KEY);
      setEditingRejected(false);
      toast.success('Verificación enviada', 'Tu cuenta está en revisión.');
      navigate('/mi-credito');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo completar tu registro.';
      setFieldError(msg);
      toast.error('Error al registrar', msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto max-w-lg space-y-5 px-4 py-8">
      <Stepper steps={STEPS} current={step} />

      <Card className="space-y-5">
        {step === 0 && (
          <div className="space-y-4">
            <h1 className="text-lg font-extrabold text-white">Tus datos personales</h1>
            <Input
              label="Nombre completo *"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ej. María Gómez"
              error={fieldError && fullName.trim().length < 3 ? fieldError : undefined}
            />
            <Input
              label="Cédula o identificación *"
              value={idNumber}
              onChange={(e) => setIdNumber(e.target.value)}
              placeholder="Ej. V-24567890"
              hint="No se guarda en el navegador; se envía de forma privada."
              error={fieldError && idNumber.trim().length < 5 ? fieldError : undefined}
            />
            <Input
              label="Fecha de nacimiento (opcional)"
              type="date"
              value={birthDate}
              onChange={(e) => setBirthDate(e.target.value)}
            />
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <h1 className="text-lg font-extrabold text-white">Tu contacto</h1>
            <Input
              label="WhatsApp / Teléfono *"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Ej. 0412-1234567"
              error={fieldError || undefined}
            />
            <Input
              label="Correo electrónico"
              value={firebaseUser.email || ''}
              disabled
              hint="Verificado con tu cuenta de Google."
            />
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h1 className="text-lg font-extrabold text-white">Foto de tu rostro (Selfie)</h1>
            <p className="text-xs text-[#94a3b8]">
              Solo el equipo autorizado de Alba Fitness la verá para confirmar tu identidad.
            </p>

            {cameraOpen ? (
              <div className="space-y-3">
                <video ref={videoRef} playsInline muted className="h-64 w-full rounded-2xl bg-black object-cover" />
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" onClick={stopCamera}>
                    Cancelar
                  </Button>
                  <Button type="button" variant="primary" onClick={capturePhoto}>
                    <Camera className="h-4 w-4" />
                    <span>Tomar foto</span>
                  </Button>
                </div>
              </div>
            ) : selfieDataUrl ? (
              <div className="space-y-3">
                <img
                  src={selfieDataUrl}
                  alt="Vista previa de selfie"
                  className="mx-auto h-56 w-56 rounded-2xl border border-[#334155] object-cover"
                />
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" onClick={() => setSelfieDataUrl('')}>
                    <RefreshCw className="h-4 w-4" />
                    <span>Repetir</span>
                  </Button>
                  <Button type="button" variant="primary" onClick={handleNext}>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Usar esta</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <Button type="button" variant="primary" onClick={startCamera} className="w-full">
                  <Camera className="h-4 w-4" />
                  <span>Abrir cámara</span>
                </Button>
                <label className="press-scale flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] border border-[#334155] bg-[#090b10] text-sm font-bold text-slate-200 hover:border-orange-500">
                  <Upload className="h-4 w-4" />
                  <span>Subir foto desde galería</span>
                  <input type="file" accept="image/*" capture="user" onChange={handleFileUpload} className="hidden" />
                </label>
              </div>
            )}

            {fieldError && <p className="text-xs font-medium text-rose-400">{fieldError}</p>}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h1 className="text-lg font-extrabold text-white">Condiciones de Alba Credit</h1>
            <div className="max-h-44 space-y-2 overflow-y-auto rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-xs text-slate-300">
              <p>1. Tu línea de crédito comienza en nivel <strong>Bronce</strong> y crece según tu puntualidad de pago.</p>
              <p>2. Cada pago en bolívares se calcula usando la tasa oficial vigente del BCV y queda en estado <strong>En revisión</strong> hasta ser confirmado.</p>
              <p>3. Si presentas retraso, podrás solicitar prórroga antes del vencimiento o regularizar tu saldo para recuperar tu nivel.</p>
              <p>4. Tus datos y fotografía se usan únicamente para validar tu identidad dentro de Alba Fitness.</p>
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-200">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#f97316]"
              />
              <span>Acepto las condiciones de uso y verificación de identidad de Alba Finance.</span>
            </label>
            {fieldError && <p className="text-xs font-medium text-rose-400">{fieldError}</p>}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={step === 0 || submitting}
            onClick={() => {
              setFieldError(null);
              setStep((s) => Math.max(0, s - 1));
            }}
          >
            Atrás
          </Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" variant="primary" onClick={handleNext}>
              Continuar
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              loading={submitting}
              disabled={!termsAccepted}
              onClick={handleSubmit}
            >
              Enviar verificación
            </Button>
          )}
        </div>
      </Card>
    </main>
  );
};
