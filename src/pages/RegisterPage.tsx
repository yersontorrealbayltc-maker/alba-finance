import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Camera, CheckCircle2, CreditCard, Phone, ShieldAlert, Upload, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { registerClientKyc } from '../services/firestoreService';
import { compressImageToDataUrl } from '../utils/financeEngine';

export const RegisterPage: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole, signInWithGoogle } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [selfieDataUrl, setSelfieDataUrl] = useState('');
  const [idCardDataUrl, setIdCardDataUrl] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (firebaseUser?.displayName && !fullName) {
      setFullName(firebaseUser.displayName);
    }
  }, [firebaseUser, fullName]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }

  if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
  if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;
  if (profile) return <Navigate to="/mi-cuenta" replace />;

  const startCamera = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setError('No se pudo abrir la cámara. Puedes subir una foto de tu rostro desde tu dispositivo.');
    }
  };

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOpen(false);
  };

  const captureSelfie = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    const size = 360;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const minSide = Math.min(video.videoWidth || size, video.videoHeight || size);
    const sx = ((video.videoWidth || size) - minSide) / 2;
    const sy = ((video.videoHeight || size) - minSide) / 2;
    ctx.drawImage(video, sx, sy, minSide, minSide, 0, 0, size, size);
    setSelfieDataUrl(canvas.toDataURL('image/jpeg', 0.72));
    stopCamera();
  };

  const handleImageUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'selfie' | 'idCard'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageToDataUrl(file, 380, 0.72);
      if (target === 'selfie') setSelfieDataUrl(compressed);
      else setIdCardDataUrl(compressed);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al procesar la imagen.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    let currentUser = firebaseUser;
    if (!currentUser) {
      currentUser = await signInWithGoogle();
      if (!currentUser) return;
    }

    if (fullName.trim().length < 3) {
      setError('Ingresa tu nombre completo.');
      return;
    }
    if (phone.trim().length < 7) {
      setError('Ingresa un número de teléfono válido (preferiblemente con WhatsApp).');
      return;
    }
    if (idNumber.trim().length < 5) {
      setError('Ingresa tu número de cédula o identificación.');
      return;
    }
    if (!selfieDataUrl) {
      setError('Debes tomar o subir una foto clara de tu rostro para validar tu identidad.');
      return;
    }
    if (!termsAccepted) {
      setError('Debes aceptar las condiciones del sistema de fiados inteligentes y mora progresiva.');
      return;
    }

    setSubmitting(true);
    try {
      await registerClientKyc({
        uid: currentUser.uid,
        email: currentUser.email || '',
        fullName,
        phone,
        idNumber,
        selfieDataUrl,
        idCardDataUrl,
      });
      navigate('/mi-cuenta', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al completar el registro.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-6 shadow-2xl sm:p-8">
        <div className="mb-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/15 px-3 py-1 text-xs font-semibold text-orange-300">
            Registro de cliente · Alba Fitness
          </span>
          <h1 className="mt-3 text-2xl font-extrabold text-white">Completa tu verificación</h1>
          <p className="mt-1 text-sm text-slate-400">
            Tus datos y foto de rostro son privados y solo los revisa el equipo autorizado de Alba Fitness.
            Toda cuenta nueva inicia en nivel <strong className="text-slate-200">Nuevo ($0)</strong> hasta
            validar tu identidad e historial.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {firebaseUser?.email && (
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 px-4 py-3 text-xs text-slate-300">
              Correo verificado: <span className="font-semibold text-white">{firebaseUser.email}</span>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                Nombre completo *
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ej. Carlos Mendoza"
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 py-2.5 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                Teléfono (WhatsApp) *
              </label>
              <div className="relative">
                <Phone className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-500" />
                <input
                  type="tel"
                  required
                  maxLength={30}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Ej. 584121234567"
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 py-2.5 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">
              Cédula / Identificación *
            </label>
            <div className="relative">
              <CreditCard className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-500" />
              <input
                type="text"
                required
                maxLength={40}
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="Ej. V-26.450.123"
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950 py-2.5 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Selfie capture */}
          <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-white">Foto de rostro (Selfie) *</p>
                <p className="text-[11px] text-slate-400">
                  Usa tu cámara o sube una foto clara donde se vea tu cara.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={cameraOpen ? stopCamera : startCamera}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-orange-500/40 bg-orange-500/15 px-3 py-2 text-xs font-semibold text-orange-300 transition hover:bg-orange-500/25"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>{cameraOpen ? 'Cerrar cámara' : 'Tomar selfie'}</span>
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Subir foto</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="user"
                    onChange={(e) => handleImageUpload(e, 'selfie')}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {cameraOpen && (
              <div className="mt-4 flex flex-col items-center gap-3">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="h-56 w-56 rounded-2xl border border-orange-500/40 object-cover"
                />
                <button
                  type="button"
                  onClick={captureSelfie}
                  className="rounded-xl bg-orange-500 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400"
                >
                  Capturar foto
                </button>
              </div>
            )}

            {selfieDataUrl && !cameraOpen && (
              <div className="mt-4 flex items-center gap-4">
                <img
                  src={selfieDataUrl}
                  alt="Selfie de verificación"
                  className="h-20 w-20 rounded-2xl border border-emerald-500/40 object-cover"
                />
                <div className="text-xs text-emerald-300">
                  <p className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-4 w-4" />
                    Foto de rostro lista
                  </p>
                  <p className="mt-0.5 text-slate-400">Solo visible para validación interna de Alba Fitness.</p>
                </div>
              </div>
            )}
          </div>

          {/* Optional ID photo */}
          <div className="rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-slate-200">Foto de cédula (opcional)</p>
                <p className="text-[11px] text-slate-400">Acelera la aprobación de tu nivel de crédito.</p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800">
                <Upload className="h-3.5 w-3.5" />
                <span>{idCardDataUrl ? 'Cambiar foto' : 'Adjuntar cédula'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => handleImageUpload(e, 'idCard')}
                  className="hidden"
                />
              </label>
            </div>
            {idCardDataUrl && (
              <img
                src={idCardDataUrl}
                alt="Documento de identidad"
                className="mt-3 h-24 rounded-xl border border-slate-700 object-cover"
              />
            )}
          </div>

          {/* Express terms acceptance */}
          <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/5 p-4 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-600 accent-orange-500"
            />
            <span className="leading-relaxed">
              Acepto expresamente las condiciones del sistema de fiados inteligentes de{' '}
              <strong className="text-white">Alba Fitness</strong>: límites según reputación, período de
              gracia de 3 días, suspensión de crédito a partir del día 4, cargo único de mora de{' '}
              <strong className="text-amber-300">$0.50</strong> entre los días 8 y 14 por obligación vencida,
              y bloqueo de acceso hasta regularizar en caso de retraso prolongado.
            </span>
          </label>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 py-3.5 text-sm font-bold text-slate-950 shadow-lg shadow-orange-500/20 transition hover:brightness-110 disabled:opacity-60"
          >
            {submitting ? 'Guardando tu registro...' : 'Crear mi cuenta Alba Fitness'}
          </button>
        </form>
      </div>
    </main>
  );
};
