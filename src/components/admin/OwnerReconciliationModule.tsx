import { VE_BANKS, detectBankCode } from '../../../shared/albaCredit/bankCatalog';
import React, { useEffect, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { ArrowRight, Building2, CheckCircle2, Link2, RotateCcw, Unlink, Upload, XCircle } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../context/AuthContext';
import { albaCreditApi } from '../../services/albaCreditClient';
import type { BankAccountConfig, PaymentReport } from '../../../shared/albaCredit/types';
import { formatUsdCents, formatVesCents } from '../../../shared/albaCredit/money';
import { formatShortDate } from '../../utils/financeEngine';
import { Badge, Button, Card, EmptyState, Input, Tabs } from '../ui/Primitives';
import { Modal } from '../ui/Overlays';
import { BankLogo } from '../ui/BankLogo';
import { useToast } from '../ui/ToastProvider';

interface BankStatementLine {
  id: string;
  date: string;
  reference: string;
  amountVesCents: number;
  description: string;
  suggestedReportId?: string | null;
  linkedReportId?: string | null;
  status: 'pendiente' | 'vinculado' | 'movimiento_creado';
  createdAt: string;
}

type PayTab = 'revisar' | 'historial' | 'conciliacion' | 'cuentas';

export const OwnerReconciliationModule: React.FC = () => {
  const { firebaseUser } = useAuth();
  const toast = useToast();

  const [subTab, setSubTab] = useState<PayTab>('revisar');
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountConfig[]>([]);
  const [statementLines, setStatementLines] = useState<BankStatementLine[]>([]);

  // Side-by-side review cursor
  const [reviewIdx, setReviewIdx] = useState(0);
  const [partialUsd, setPartialUsd] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [busy, setBusy] = useState(false);

  // History filter & Reversal modal
  const [histFilter, setHistFilter] = useState<'CONFIRMED' | 'PARTIAL' | 'REJECTED'>('CONFIRMED');
  const [reverseTarget, setReverseTarget] = useState<PaymentReport | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Bank account form
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [bankName, setBankName] = useState('');
  const [holder, setHolder] = useState('');
  const [taxId, setTaxId] = useState('');
  const [accNum, setAccNum] = useState('');
  const [label, setLabel] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [accType, setAccType] = useState<'pago_movil' | 'corriente' | 'ahorro' | 'binance'>('pago_movil');

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    unsubs.push(
      onSnapshot(collection(db, 'payment_reports'), (snap) => {
        const list = snap.docs.map((d) => d.data() as PaymentReport);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setReports(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'bank_accounts'), (snap) => {
        setBankAccounts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankAccountConfig, 'id'>) })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'bank_statement_lines'), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankStatementLine, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setStatementLines(list);
      }, () => {})
    );
    return () => unsubs.forEach((u) => u());
  }, []);

  const pending = reports.filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW');
  const currentReview = pending[reviewIdx] || pending[0] || null;
  const histList = reports.filter((r) => r.status === histFilter);

  const handleConfirm = async (rep: PaymentReport) => {
    setBusy(true);
    try {
      const customCents = partialUsd.trim() ? Math.round(Number(partialUsd) * 100) : undefined;
      await albaCreditApi.confirmPaymentReport(rep.id, customCents);
      setPartialUsd('');
      toast.success('Pago confirmado', `Ref. ${rep.referenceNumber} acreditada en el ledger.`);
    } catch (err) {
      toast.error('No se pudo confirmar', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (rep: PaymentReport) => {
    if (rejectReason.trim().length < 5) {
      toast.warning('Indica un motivo de rechazo (mínimo 5 caracteres)');
      return;
    }
    setBusy(true);
    try {
      await albaCreditApi.rejectPaymentReport(rep.id, rejectReason.trim());
      setRejectReason('');
      toast.info('Reporte rechazado');
    } catch (err) {
      toast.error('Error rechazando reporte', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleReverse = async () => {
    if (!reverseTarget || reverseReason.trim().length < 6) {
      toast.warning('Indica un motivo detallado (mínimo 6 caracteres)');
      return;
    }
    setBusy(true);
    try {
      await albaCreditApi.reversePaymentReport(reverseTarget.id, reverseReason.trim());
      setReverseTarget(null);
      setReverseReason('');
      toast.success('Reverso aplicado', 'Asiento compensatorio creado y saldo restaurado.');
    } catch (err) {
      toast.error('No se pudo reversar', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      // Expects CSV: fecha,referencia,monto_bs,descripcion (skips header if non-numeric)
      const rows: { date: string; reference: string; amountVesCents: number; description: string }[] = [];
      for (const line of lines) {
        const parts = line.split(/[;,]/).map((s) => s.replace(/^"|"$/g, '').trim());
        if (parts.length < 3) continue;
        const amt = Number(parts[2].replace(',', '.'));
        if (!Number.isFinite(amt) || amt <= 0) continue;
        rows.push({
          date: parts[0],
          reference: parts[1],
          amountVesCents: Math.round(amt * 100),
          description: parts[3] || 'Movimiento bancario CSV',
        });
      }
      if (rows.length === 0) {
        toast.warning('CSV vacío o inválido', 'Usa columnas: fecha, referencia, monto_bs, descripcion');
        return;
      }
      setBusy(true);
      const res = await albaCreditApi.importBankStatement(rows);
      toast.success('Extracto importado', `${res.importedCount} líneas (${res.suggestedMatches} coincidencias sugeridas). Ningún pago se confirma automáticamente.`);
    } catch (err) {
      toast.error('Error importando CSV', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleAddBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setBusy(true);
    try {
      const payload = {
        label: label.trim(),
        bankCode: accType === 'binance' ? '' : detectBankCode(accNum) || bankCode,
        bankName: accType === 'binance' ? 'Binance Pay' : VE_BANKS[detectBankCode(accNum) || bankCode] || bankName.trim(),
        accountHolder: holder.trim(),
        taxOrPersonalId: accType === 'binance' ? 'N/A' : taxId.trim(),
        accountNumberOrPhone: accNum.trim(),
        accountType: accType,
        currency: accType === 'binance' ? ('USD' as const) : ('VES' as const),
        instructions: '',
        updatedBy: firebaseUser.uid,
        updatedAt: new Date().toISOString(),
      };
      if (editingBankId) {
        await updateDoc(doc(db, 'bank_accounts', editingBankId), payload);
        toast.success('Cuenta bancaria actualizada');
      } else {
        await addDoc(collection(db, 'bank_accounts'), { ...payload, active: true });
        toast.success('Cuenta bancaria guardada');
      }
      setEditingBankId(null);
      setBankName('');
      setHolder('');
      setTaxId('');
      setAccNum('');
      setLabel('');
      setBankCode('');
    } catch (err) {
      toast.error('Error guardando cuenta', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Tabs
        items={[
          { id: 'revisar', label: 'Por revisar', badge: pending.length },
          { id: 'historial', label: 'Historial' },
          { id: 'conciliacion', label: 'Conciliación CSV', badge: statementLines.filter((l) => l.status === 'pendiente').length },
          { id: 'cuentas', label: 'Cuentas', badge: bankAccounts.length },
        ]}
        active={subTab}
        onChange={setSubTab}
      />

      {/* Side-by-side Receipt Review */}
      {subTab === 'revisar' && (
        !currentReview ? (
          <EmptyState
            icon={<CheckCircle2 className="h-8 w-8 text-emerald-400" />}
            title="No hay comprobantes por revisar"
            description="Todos los reportes bancarios de tus clientes están al día."
          />
        ) : (
          <Card className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-6">
              {currentReview.receiptImageDataUrl ? (
                <img
                  src={currentReview.receiptImageDataUrl}
                  alt="Comprobante bancario"
                  className="max-h-[420px] w-full rounded-2xl border border-[#334155] bg-[#090b10] object-contain"
                />
              ) : (
                <div className="flex h-64 items-center justify-center rounded-2xl border border-[#1e293b] bg-[#090b10] text-xs text-[#94a3b8]">
                  Sin imagen adjunta
                </div>
              )}
            </div>
            <div className="flex flex-col justify-between space-y-4 lg:col-span-6">
              <div className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <Badge tone="warning">Pendiente {reviewIdx + 1} de {pending.length}</Badge>
                  {pending.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setReviewIdx((i) => (i + 1) % pending.length)}
                    >
                      <span>Siguiente</span>
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <h3 className="text-lg font-extrabold text-white">{currentReview.customerName}</h3>
                <div className="space-y-1 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-xs tabular-nums">
                  <p>Banco origen: <strong className="text-white">{currentReview.originBank}</strong></p>
                  <p>Referencia: <strong className="text-orange-300">{currentReview.referenceNumber}</strong></p>
                  <p>Reportado: <strong className="text-white">{formatVesCents(currentReview.reportedAmountVesCents)}</strong></p>
                  <p>Esperado: <strong>{formatVesCents(currentReview.expectedAmountVesCents)}</strong> ({formatUsdCents(currentReview.expectedAmountUsdCents)})</p>
                  <p>Tasa BCV: <strong>Bs. {currentReview.appliedBcvRate.toFixed(4)}</strong> ({formatShortDate(currentReview.appliedBcvEffectiveDate)})</p>
                </div>
                <Input
                  label="Confirmar monto parcial en USD (opcional)"
                  type="number"
                  step="0.01"
                  value={partialUsd}
                  onChange={(e) => setPartialUsd(e.target.value)}
                  placeholder={`Total: ${(currentReview.expectedAmountUsdCents / 100).toFixed(2)}`}
                />
                <Input
                  label="Motivo obligatorio si rechazas"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Ej. Referencia no aparece en extracto"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button variant="danger" loading={busy} onClick={() => handleReject(currentReview)}>
                  <XCircle className="h-4 w-4" />
                  <span>Rechazar</span>
                </Button>
                <Button variant="primary" loading={busy} onClick={() => handleConfirm(currentReview)}>
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Confirmar</span>
                </Button>
              </div>
            </div>
          </Card>
        )
      )}

      {/* History with Reversal */}
      {subTab === 'historial' && (
        <div className="space-y-3">
          <div className="flex gap-1.5">
            {(['CONFIRMED', 'PARTIAL', 'REJECTED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setHistFilter(st)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                  histFilter === st ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
                }`}
              >
                {st === 'CONFIRMED' ? 'Confirmados' : st === 'PARTIAL' ? 'Parciales' : 'Rechazados'}
              </button>
            ))}
          </div>
          {histList.length === 0 ? (
            <EmptyState title="Sin pagos en esta categoría" description="Aún no hay registros con este estado." />
          ) : (
            histList.slice(0, 25).map((r) => (
              <Card key={r.id} className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <p className="font-extrabold text-white">{r.customerName} · Ref. {r.referenceNumber} ({r.originBank})</p>
                  <p className="text-[#94a3b8] tabular-nums">
                    {formatVesCents(r.reportedAmountVesCents)} · {formatUsdCents(r.confirmedUsdCents ?? r.expectedAmountUsdCents)} · {formatShortDate(r.createdAt)}
                  </p>
                  {r.rejectionReason && <p className="text-rose-300">{r.rejectionReason}</p>}
                </div>
                {(r.status === 'CONFIRMED' || r.status === 'PARTIAL') && (
                  <Button size="sm" variant="danger" onClick={() => setReverseTarget(r)}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reversar</span>
                  </Button>
                )}
              </Card>
            ))
          )}
        </div>
      )}

      {/* Bank Statement CSV Reconciliation (NEVER auto-confirms) */}
      {subTab === 'conciliacion' && (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-white">Importar extracto bancario (CSV)</h3>
              <p className="text-xs text-[#94a3b8]">
                Columnas: <code>fecha, referencia, monto_bs, descripcion</code>. Sugiere coincidencias pero <strong>nunca confirma solo</strong>.
              </p>
            </div>
            <label className="press-scale inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[14px] bg-[#f97316] px-4 text-xs font-bold text-slate-950">
              <Upload className="h-4 w-4" />
              <span>Importar extracto CSV</span>
              <input type="file" accept=".csv,text/csv" onChange={handleCsvImport} className="hidden" />
            </label>
          </Card>

          {statementLines.length === 0 ? (
            <EmptyState title="Sin líneas de extracto" description="Importa un archivo CSV bancario para conciliar referencias." />
          ) : (
            <div className="space-y-2.5">
              {statementLines.slice(0, 30).map((line) => (
                <Card key={line.id} className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-bold text-white">
                      Ref. {line.reference} · <span className="text-orange-300 tabular-nums">{formatVesCents(line.amountVesCents)}</span>
                    </p>
                    <p className="text-[#94a3b8]">{formatShortDate(line.date)} · {line.description}</p>
                    {line.suggestedReportId && !line.linkedReportId && (
                      <p className="mt-1 text-emerald-300">Coincidencia sugerida: reporte {line.suggestedReportId}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={line.status === 'vinculado' ? 'success' : 'warning'}>{line.status}</Badge>
                    {line.suggestedReportId && line.status === 'pendiente' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={async () => {
                          await updateDoc(doc(db, 'bank_statement_lines', line.id), {
                            linkedReportId: line.suggestedReportId,
                            status: 'vinculado',
                          });
                          toast.success('Línea vinculada (revisa en Por revisar para confirmar)');
                        }}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        <span>Vincular</span>
                      </Button>
                    )}
                    {line.status === 'vinculado' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await updateDoc(doc(db, 'bank_statement_lines', line.id), {
                            linkedReportId: null,
                            status: 'pendiente',
                          });
                          toast.info('Desvinculado');
                        }}
                      >
                        <Unlink className="h-3.5 w-3.5" />
                        <span>Desvincular</span>
                      </Button>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bank Accounts */}
      {subTab === 'cuentas' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <form onSubmit={handleAddBank} className="space-y-3">
              <h3 className="flex items-center gap-2 text-sm font-extrabold text-white">
                <Building2 className="h-4 w-4 text-orange-400" />
                Agregar cuenta receptora
              </h3>
              <Input label="Nombre a mostrar *" required placeholder="Ej. Banco de Venezuela sede Chivacoa" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
              {accType !== 'binance' && (
                <select required aria-label="Banco" value={detectBankCode(accNum) || bankCode} onChange={(e) => setBankCode(e.target.value)}
                  className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white">
                  <option value="">Selecciona el banco</option>
                  {Object.entries(VE_BANKS).map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}
                </select>
              )}
              <Input label="Titular *" required value={holder} onChange={(e) => setHolder(e.target.value)} />
              {accType !== 'binance' && <Input label="Cédula / RIF *" required value={taxId} onChange={(e) => setTaxId(e.target.value)} />}
              <Input label={accType === 'binance' ? 'Correo de Binance Pay *' : 'Teléfono Pago Móvil o cuenta de 20 dígitos *'} type={accType === 'binance' ? 'email' : 'text'} required value={accNum} onChange={(e) => setAccNum(e.target.value)} />
              <select
                value={accType}
                onChange={(e) => setAccType(e.target.value as 'pago_movil' | 'corriente' | 'ahorro' | 'binance')}
                className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
              >
                <option value="pago_movil">Pago Móvil (VES)</option>
                <option value="corriente">Cuenta Corriente</option>
                <option value="ahorro">Cuenta Ahorro</option>
                <option value="binance">Binance Pay</option>
              </select>
              <div className="flex gap-2">
                <Button type="submit" variant="primary" loading={busy} className="flex-1">
                  {editingBankId ? 'Actualizar cuenta' : 'Guardar cuenta'}
                </Button>
                {editingBankId && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setEditingBankId(null);
                      setBankName('');
                      setHolder('');
                      setTaxId('');
                      setAccNum('');
                    }}
                  >
                    Cancelar
                  </Button>
                )}
              </div>
            </form>
          </Card>

          <div className="space-y-2.5">
            {bankAccounts.map((b) => (
              <Card key={b.id} className="text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <BankLogo code={b.bankCode} binance={b.accountType === 'binance'} />
                    <div>
                      <strong className="block text-sm text-white">{b.label || b.bankName}</strong>
                      <span className="text-[11px] text-[#94a3b8]">
                        {b.accountType === 'binance' ? 'Binance Pay (USD)' : `${b.bankCode ? `${b.bankCode} · ` : ''}${b.bankName}`}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone={b.active ? 'success' : 'neutral'}>{b.active ? 'Activa' : 'Inactiva'}</Badge>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingBankId(b.id);
                        setBankName(b.bankName);
                        setLabel(b.label || b.bankName);
                        setBankCode(b.bankCode || '');
                        setHolder(b.accountHolder);
                        setTaxId(b.taxOrPersonalId);
                        setAccNum(b.accountNumberOrPhone);
                        setAccType((b.accountType as 'pago_movil' | 'corriente' | 'ahorro' | 'binance') || 'pago_movil');
                      }}
                    >
                      Editar
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        if (!firebaseUser) return;
                        await updateDoc(doc(db, 'bank_accounts', b.id), {
                          active: !b.active,
                          updatedBy: firebaseUser.uid,
                          updatedAt: new Date().toISOString(),
                        });
                        toast.info(b.active ? 'Cuenta desactivada' : 'Cuenta activada para clientes');
                      }}
                    >
                      {b.active ? 'Desactivar' : 'Activar'}
                    </Button>
                  </div>
                </div>
                <p className="text-[#94a3b8]">{b.accountHolder} · {b.taxOrPersonalId}</p>
                <p className="font-bold text-orange-300">{b.accountNumberOrPhone}</p>
              </Card>
            ))}
            <Card className="border-sky-500/30 bg-sky-500/10 text-xs text-sky-200">
              <p className="font-bold">Vista previa · Así lo ven tus clientes en Pagar → A dónde:</p>
              <p className="mt-1">
                {bankAccounts.filter((b) => b.active).length > 0
                  ? `${bankAccounts.filter((b) => b.active).length} cuenta(s) activa(s) listas con botones de copia rápida.`
                  : 'El gym aún no publicó cuentas (se mostrará botón de WhatsApp).'}
              </p>
            </Card>
          </div>
        </div>
      )}

      <Modal open={reverseTarget !== null} onClose={() => setReverseTarget(null)} title="Reversar pago confirmado">
        <div className="space-y-4">
          <p className="text-xs text-[#94a3b8]">
            Crea un asiento compensatorio en el ledger y restaura el saldo de la cuota sin borrar ningún registro.
          </p>
          <Input
            label="Motivo obligatorio (mínimo 6 caracteres)"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="Ej. Transferencia reversada por el banco"
          />
          <Button variant="danger" loading={busy} onClick={handleReverse} className="w-full">
            Confirmar reverso contable
          </Button>
        </div>
      </Modal>
    </div>
  );
};
