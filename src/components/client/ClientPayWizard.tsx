import React, { useMemo, useState } from 'react';
import { Building2, Camera, Check, CheckCircle2, Copy, Store, Upload } from 'lucide-react';
import type { BankAccountConfig, CreditInstallment } from '../../../shared/albaCredit/types';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { albaCreditApi } from '../../services/albaCreditClient';
import { compressImageToDataUrl, formatShortDate, todayIsoDate } from '../../utils/financeEngine';
import { Badge, Button, Card, Input, MoneyInput, Stepper } from '../ui/Primitives';
import { Modal } from '../ui/Overlays';
import { useToast } from '../ui/ToastProvider';
import { useOnlineStatus } from '../OfflineBanner';

interface Props {
  unpaidInstallments: CreditInstallment[];
  initialSelectedIds: string[];
  bankAccounts: BankAccountConfig[];
  bcvQuote: {
    available: boolean;
    rate: number | null;
    effectiveDate: string | null;
    verificationStatus: string;
  } | null;
  availableBonusCents?: number;
  maxBonusCoveragePct?: number;
  legacyFiadoDebtUsd: number;
  onSuccess: () => void;
}

const STEPS = ['Qué pagar', 'A dónde', 'Reportar', 'Confirmar'];

export const ClientPayWizard: React.FC<Props> = ({
  unpaidInstallments,
  initialSelectedIds,
  bankAccounts,
  bcvQuote,
  availableBonusCents = 0,
  maxBonusCoveragePct = 50,
  legacyFiadoDebtUsd,
  onSuccess,
}) => {
  const toast = useToast();
  const online = useOnlineStatus();
  const today = todayIsoDate();

  // Sort overdue first
  const sortedInstallments = useMemo(() => {
    return [...unpaidInstallments].sort((a, b) => {
      const aOver = a.dueDate < today ? 0 : 1;
      const bOver = b.dueDate < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      return a.dueDate.localeCompare(b.dueDate);
    });
  }, [unpaidInstallments, today]);

  const [step, setStep] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialSelectedIds.length > 0
      ? initialSelectedIds
      : sortedInstallments[0]
        ? [sortedInstallments[0].id]
        : []
  );
  const [useBonus, setUseBonus] = useState(false);
  const [selectedBankId, setSelectedBankId] = useState(() => bankAccounts[0]?.id || '');
  const [originBank, setOriginBank] = useState('');
  const [paymentDate, setPaymentDate] = useState(today);
  const [reportedVes, setReportedVes] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [receiptImage, setReceiptImage] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [gymPayOpen, setGymPayOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [doneResult, setDoneResult] = useState<{ ref: string; count: number; usdCents: number } | null>(null);

  const selectedList = sortedInstallments.filter((i) => selectedIds.includes(i.id));
  const rawTotalUsdCents = selectedList.reduce((s, i) => s + i.remainingUsdCents, 0);
  const maxBonusCents = Math.min(availableBonusCents, Math.floor((rawTotalUsdCents * maxBonusCoveragePct) / 100));
  const appliedBonusCents = useBonus ? maxBonusCents : 0;
  const totalUsdCents = Math.max(0, rawTotalUsdCents - appliedBonusCents);
  const totalVesCents =
    bcvQuote?.available && bcvQuote.rate ? convertUsdCentsToVesCents(totalUsdCents, bcvQuote.rate) : null;
  const activeBank = bankAccounts.find((b) => b.id === selectedBankId) || bankAccounts[0] || null;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCopyField = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(`${label} copiado`);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error('No se pudo copiar al portapapeles');
    }
  };

  const handleReceiptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file, 720, 0.72);
      setReceiptImage(dataUrl);
      toast.success('Comprobante cargado');
    } catch {
      toast.error('No se pudo procesar la imagen');
    }
  };

  const handleNext = () => {
    if (step === 0 && selectedList.length === 0) {
      toast.warning('Elige al menos una cuota para pagar');
      return;
    }
    if (step === 1 && !activeBank) {
      toast.warning('Aún no hay cuentas bancarias configuradas');
      return;
    }
    if (step === 2) {
      const vesCents = Math.round(Number(reportedVes) * 100);
      if (!originBank.trim() || !referenceNumber.trim() || !receiptImage || !Number.isInteger(vesCents) || vesCents <= 0) {
        toast.warning('Completa banco, referencia, monto en Bs y comprobante');
        return;
      }
    }
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  const handleSubmit = async () => {
    if (!online) {
      toast.error('Sin conexión', 'Conéctate a internet para enviar tu pago.');
      return;
    }
    if (!activeBank || selectedList.length === 0) return;
    const vesCents = Math.round(Number(reportedVes) * 100);
    setSubmitting(true);
    try {
      const idemKey = `${selectedList.map((i) => i.id).join('_').slice(0, 24)}_${referenceNumber.trim()}_${Date.now()}`;
      if (selectedList.length === 1) {
        await albaCreditApi.submitPaymentReport({
          installmentId: selectedList[0].id,
          bankAccountId: activeBank.id,
          originBank: originBank.trim(),
          referenceNumber: referenceNumber.trim(),
          reportedAmountVesCents: vesCents,
          paymentDate,
          receiptImageDataUrl: receiptImage,
          idempotencyKey: idemKey,
        });
      } else {
        await albaCreditApi.submitBatchPaymentReport({
          installmentIds: selectedList.map((i) => i.id),
          bankAccountId: activeBank.id,
          originBank: originBank.trim(),
          referenceNumber: referenceNumber.trim(),
          reportedAmountVesCents: vesCents,
          paymentDate,
          receiptImageDataUrl: receiptImage,
          idempotencyKey: idemKey,
        });
      }
      setDoneResult({ ref: referenceNumber.trim(), count: selectedList.length, usdCents: totalUsdCents });
      toast.success('Pago reportado', 'Tu comprobante quedó En revisión.');
    } catch (err) {
      toast.error('No se pudo reportar el pago', err instanceof Error ? err.message : 'Error de red');
    } finally {
      setSubmitting(false);
    }
  };

  if (doneResult) {
    return (
      <Card className="space-y-4 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
          <CheckCircle2 className="h-8 w-8" />
        </div>
        <Badge tone="warning">En revisión</Badge>
        <h2 className="text-xl font-extrabold text-white">¡Recibimos tu reporte!</h2>
        <p className="text-sm text-[#94a3b8]">
          Referencia <strong className="text-white">{doneResult.ref}</strong> por{' '}
          <strong className="text-orange-300">{formatUsdCents(doneResult.usdCents)}</strong> ({doneResult.count}{' '}
          cuota{doneResult.count > 1 ? 's' : ''}). Te avisaremos en la campana apenas se confirme en banco.
        </p>
        <Button variant="primary" onClick={onSuccess} className="w-full">
          Ver en Actividad
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <Stepper steps={STEPS} current={step} />

      <Card className="space-y-5">
        {step === 0 && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-white">Elige qué cuotas pagar</h2>
              {sortedInstallments.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedIds(sortedInstallments.map((i) => i.id))}
                >
                  Liquidar todo ({sortedInstallments.length})
                </Button>
              )}
            </div>

            {sortedInstallments.length === 0 ? (
              <p className="text-sm text-emerald-300">¡Estás al día! No tienes cuotas pendientes de Alba Credit.</p>
            ) : (
              <div className="space-y-2.5">
                {sortedInstallments.map((inst) => {
                  const checked = selectedIds.includes(inst.id);
                  const overdue = inst.dueDate < today;
                  const ves =
                    bcvQuote?.available && bcvQuote.rate
                      ? convertUsdCentsToVesCents(inst.remainingUsdCents, bcvQuote.rate)
                      : null;
                  return (
                    <label
                      key={inst.id}
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-2xl border p-4 transition ${
                        checked ? 'border-[#f97316] bg-orange-500/10' : 'border-[#1e293b] bg-[#090b10]'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleId(inst.id)}
                          className="h-5 w-5 accent-[#f97316]"
                        />
                        <div>
                          <p className="text-sm font-bold text-white">
                            Cuota {inst.installmentNumber}/{inst.totalInstallments}
                          </p>
                          <p className="text-xs text-[#94a3b8]">Vence {formatShortDate(inst.dueDate)}</p>
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <p className="text-sm font-extrabold text-white">{formatUsdCents(inst.remainingUsdCents)}</p>
                        {ves !== null && <p className="text-xs text-[#94a3b8]">{formatVesCents(ves)}</p>}
                        {overdue && <Badge tone="danger" className="mt-1">Vencida</Badge>}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {legacyFiadoDebtUsd > 0 && (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                Tienes un <strong>Fiado anterior</strong> pendiente de <strong>${legacyFiadoDebtUsd.toFixed(2)} USD</strong>. Puedes abonarlo directamente en caja en el gimnasio.
              </div>
            )}

            {rawTotalUsdCents > 0 && maxBonusCents > 0 && (
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs">
                <div>
                  <p className="font-bold text-emerald-200">🎁 Usar mi bono de regalo (opcional)</p>
                  <p className="text-[11px] text-emerald-200/80">
                    Descuenta hasta {formatUsdCents(maxBonusCents)} (máx. {maxBonusCoveragePct}% del pago)
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={useBonus}
                  onChange={(e) => setUseBonus(e.target.checked)}
                  className="h-5 w-5 accent-emerald-500"
                />
              </label>
            )}

            {totalUsdCents > 0 && (
              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 tabular-nums transition-all duration-300">
                <p className="text-xs text-[#94a3b8]">
                  Total a pagar ({selectedList.length} cuota/s)
                  {appliedBonusCents > 0 ? ` · Bono aplicado -${formatUsdCents(appliedBonusCents)}` : ''}
                </p>
                <p className="mt-0.5 text-2xl font-extrabold text-white">{formatUsdCents(totalUsdCents)}</p>
                <p className="text-xs font-semibold text-orange-300">
                  {totalVesCents !== null && bcvQuote?.rate
                    ? `${formatVesCents(totalVesCents)} · Tasa BCV Bs. ${bcvQuote.rate.toFixed(4)} (${formatShortDate(bcvQuote.effectiveDate)})`
                    : 'Tasa BCV no disponible en este momento'}
                </p>
              </div>
            )}

            {totalUsdCents > 0 && (
              <Button type="button" variant="secondary" onClick={() => setGymPayOpen(true)} className="w-full">
                <Store className="h-4 w-4" />
                <span>Pagaré en el gimnasio</span>
              </Button>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
              <Building2 className="h-5 w-5 text-orange-400" />
              Datos bancarios de Alba Fitness
            </h2>
            {bankAccounts.length === 0 ? (
              <div className="space-y-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
                <p className="font-bold">El gym aún no publicó cuentas bancarias activas.</p>
                <p>Escríbenos por WhatsApp para recibir los datos actualizados de pago.</p>
                <a
                  href="https://wa.me/584120000000?text=Hola%20Alba%20Fitness%2C%20necesito%20los%20datos%20bancarios%20para%20pagar%20mi%20cuota"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-emerald-500 px-4 text-xs font-bold text-slate-950"
                >
                  Escribir por WhatsApp
                </a>
              </div>
            ) : (
              <div className="space-y-3">
                {bankAccounts.map((b) => {
                  const active = (activeBank?.id || '') === b.id;
                  return (
                    <div
                      key={b.id}
                      onClick={() => setSelectedBankId(b.id)}
                      className={`cursor-pointer space-y-3 rounded-2xl border p-4 transition ${
                        active ? 'border-[#f97316] bg-orange-500/10' : 'border-[#1e293b] bg-[#090b10]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-extrabold text-white">{b.bankName}</p>
                        <Badge tone="info">{b.accountType.replace('_', ' ').toUpperCase()}</Badge>
                      </div>
                      <p className="text-xs text-[#94a3b8]">Titular: <strong className="text-white">{b.accountHolder}</strong></p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCopyField(`acc_${b.id}`, b.accountNumberOrPhone, b.accountType === 'pago_movil' ? 'Teléfono' : 'Cuenta');
                          }}
                        >
                          {copiedKey === `acc_${b.id}` ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>{b.accountType === 'pago_movil' ? 'Copiar teléfono' : 'Copiar cuenta'}</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCopyField(`rif_${b.id}`, b.taxOrPersonalId, 'Cédula / RIF');
                          }}
                        >
                          {copiedKey === `rif_${b.id}` ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>Copiar cédula/RIF</span>
                        </Button>
                      </div>
                      {totalVesCents !== null && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="w-full"
                          onClick={(e) => {
                            e.stopPropagation();
                            const val = (totalVesCents / 100).toFixed(2);
                            setReportedVes(val);
                            handleCopyField(`ves_${b.id}`, val, 'Monto en Bs');
                          }}
                        >
                          {copiedKey === `ves_${b.id}` ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>Copiar monto en Bs ({formatVesCents(totalVesCents)})</span>
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-base font-extrabold text-white">Datos de tu transferencia</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Banco de origen *"
                value={originBank}
                onChange={(e) => setOriginBank(e.target.value)}
                placeholder="Ej. Banesco, BDV, Mercantil"
              />
              <Input
                label="Número de referencia *"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Últimos dígitos o ref. completa"
              />
              <MoneyInput
                label="Monto transferido (Bs) *"
                currency="VES"
                value={reportedVes}
                onChange={setReportedVes}
                placeholder={totalVesCents ? (totalVesCents / 100).toFixed(2) : '0.00'}
              />
              <Input
                label="Fecha del pago *"
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>

            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4">
              <p className="text-xs font-semibold text-slate-300">
                {receiptImage ? 'Comprobante cargado listo para enviar' : 'Adjunta tu comprobante *'}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="press-scale flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#334155] bg-[#0f172a] text-xs font-bold text-white hover:border-orange-500">
                  <Upload className="h-4 w-4 text-orange-400" />
                  <span>Subir comprobante</span>
                  <input type="file" accept="image/*" onChange={handleReceiptFile} className="hidden" />
                </label>
                <label className="press-scale flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#334155] bg-[#0f172a] text-xs font-bold text-white hover:border-orange-500">
                  <Camera className="h-4 w-4 text-orange-400" />
                  <span>Tomar foto</span>
                  <input type="file" accept="image/*" capture="environment" onChange={handleReceiptFile} className="hidden" />
                </label>
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-base font-extrabold text-white">Revisa y envía tu pago</h2>
            <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#94a3b8]">Cuotas incluidas</span>
                <strong className="text-white">{selectedList.length}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#94a3b8]">Equivalente USD</span>
                <strong className="text-white">{formatUsdCents(totalUsdCents)}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#94a3b8]">Transferido (Bs)</span>
                <strong className="text-orange-300">Bs. {Number(reportedVes || 0).toFixed(2)}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#94a3b8]">Banco / Referencia</span>
                <strong className="text-white">{originBank} · {referenceNumber}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#94a3b8]">Cuenta receptora</span>
                <strong className="text-white">{activeBank?.bankName}</strong>
              </div>
            </div>
            <p className="text-xs text-[#94a3b8]">
              Tu pago pasará a <strong>En revisión</strong> y se acreditará al confirmarse en el banco.
            </p>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2">
          <Button type="button" variant="ghost" disabled={step === 0 || submitting} onClick={() => setStep((s) => Math.max(0, s - 1))}>
            Atrás
          </Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" variant="primary" disabled={selectedList.length === 0} onClick={handleNext}>
              Continuar
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              loading={submitting}
              disabled={!online || !bcvQuote?.available}
              onClick={handleSubmit}
            >
              Enviar pago
            </Button>
          )}
        </div>
      </Card>

      <Modal open={gymPayOpen} onClose={() => setGymPayOpen(false)} title="Pagar en el gimnasio">
        <div className="space-y-4 text-sm">
          <p className="text-[#94a3b8]">
            Muestra este monto en recepción. El encargado registrará tu pago y recibirás tu recibo al instante.
          </p>
          <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-center tabular-nums">
            <p className="text-xs text-[#94a3b8]">Monto a cancelar ({selectedList.length} cuota/s)</p>
            <p className="mt-1 text-3xl font-extrabold text-white">{formatUsdCents(totalUsdCents)}</p>
            {totalVesCents !== null && bcvQuote?.rate && (
              <p className="mt-1 text-xs font-semibold text-orange-300">
                {formatVesCents(totalVesCents)} @ BCV Bs. {bcvQuote.rate.toFixed(4)}
              </p>
            )}
          </div>
          <p className="text-xs text-amber-300">
            Nota: este aviso es solo informativo y no marca tus cuotas como pagadas hasta que las canceles en caja.
          </p>
          <Button variant="primary" onClick={() => setGymPayOpen(false)} className="w-full">
            Entendido
          </Button>
        </div>
      </Modal>
    </div>
  );
};
