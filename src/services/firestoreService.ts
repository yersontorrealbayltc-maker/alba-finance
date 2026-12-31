import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  DEFAULT_CREDIT_CONFIG,
  type CreditStatus,
  type FiadoAccount,
  type FiadoModality,
  type FinanceDistributionConfig,
  type FinanceLedgerEntry,
  type GymCreditConfig,
  type PaymentMethod,
  type ReliabilityLevel,
  type ReputationTier,
  type UserProfile,
  type UserRole,
  type VerificationStatus,
} from '../types';
import {
  addDaysIso,
  computePeriodKey,
  daysOverdue,
  deriveLevelFromPayments,
  generateReceiptId,
  getModalityLabel,
  getModalityPrice,
  roundMoney,
  todayIsoDate,
} from '../utils/financeEngine';

async function logAudit(actorUid: string, actorEmail: string, action: string, targetId: string, details: string) {
  try {
    await addDoc(collection(db, 'audit_logs'), {
      actorUid,
      actorEmail,
      action,
      targetId,
      details: details.slice(0, 390),
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('Audit log skipped:', err);
  }
}

export async function registerClientKyc(params: {
  uid: string;
  email: string;
  fullName: string;
  phone: string;
  idNumber: string;
  selfieDataUrl: string;
  idCardDataUrl?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const batch = writeBatch(db);

  const userProfile: UserProfile = {
    uid: params.uid,
    email: params.email,
    fullName: params.fullName.trim(),
    phone: params.phone.trim(),
    idNumber: params.idNumber.trim(),
    role: 'client',
    verificationStatus: 'pendiente',
    termsAccepted: true,
    createdAt: now,
    updatedAt: now,
  };

  const verificationDoc = {
    uid: params.uid,
    selfieDataUrl: params.selfieDataUrl,
    idCardDataUrl: params.idCardDataUrl || '',
    status: 'pendiente' as VerificationStatus,
    submittedAt: now,
  };

  const fiadoAccount: FiadoAccount = {
    customerId: params.uid,
    customerName: params.fullName.trim(),
    customerEmail: params.email,
    customerPhone: params.phone.trim(),
    creditLimit: 0,
    currentDebt: 0,
    availableCredit: 0,
    creditStatus: 'activa',
    paymentDueDate: null,
    reliabilityLevel: 'nuevo',
    reputationTier: 'bronce',
    onTimePayments: 0,
    currentDelays: 0,
    activeModality: null,
    activePeriodKey: null,
    lateFeeAppliedForPeriod: false,
    lastPaymentId: null,
    updatedAt: now,
  };

  batch.set(doc(db, 'users', params.uid), userProfile);
  batch.set(doc(db, 'identity_verifications', params.uid), verificationDoc);
  batch.set(doc(db, 'fiado_accounts', params.uid), fiadoAccount);

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}`);
  }
}

export async function reviewClientVerification(params: {
  customerId: string;
  status: VerificationStatus;
  reviewerUid: string;
  reviewerEmail: string;
  initialLevel?: ReliabilityLevel;
  config: GymCreditConfig;
}): Promise<void> {
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', params.customerId), {
    verificationStatus: params.status,
    updatedAt: now,
  });
  batch.update(doc(db, 'identity_verifications', params.customerId), {
    status: params.status,
    reviewedBy: params.reviewerUid,
    reviewedAt: now,
  });

  if (params.status === 'aprobado' && params.initialLevel) {
    const newLimit = params.config.limits[params.initialLevel] ?? 0;
    const accSnap = await getDoc(doc(db, 'fiado_accounts', params.customerId));
    if (accSnap.exists()) {
      const acc = accSnap.data() as FiadoAccount;
      const available = roundMoney(Math.max(0, newLimit - acc.currentDebt));
      batch.update(doc(db, 'fiado_accounts', params.customerId), {
        reliabilityLevel: params.initialLevel,
        creditLimit: newLimit,
        availableCredit: available,
        updatedAt: now,
      });
    }
  }

  try {
    await batch.commit();
    await logAudit(
      params.reviewerUid,
      params.reviewerEmail,
      'KYC_REVIEW',
      params.customerId,
      `Estado KYC: ${params.status}${params.initialLevel ? ` · Nivel inicial: ${params.initialLevel}` : ''}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${params.customerId}`);
  }
}

export async function registerFiadoAtomic(params: {
  customerId: string;
  modality: FiadoModality;
  config: GymCreditConfig;
  actorUid: string;
  actorEmail: string;
  customDescription?: string;
}): Promise<string> {
  const amount = roundMoney(getModalityPrice(params.modality, params.config));
  if (params.modality === 'semana' && !params.config.allowWeeklyOnCredit) {
    throw new Error('Los fiados semanales están desactivados en la configuración.');
  }
  if (params.modality === 'mensualidad' && !params.config.allowMonthlyOnCredit) {
    throw new Error('Los fiados mensuales están desactivados en la configuración.');
  }

  // Global 10% cap check across all accounts
  const allAccountsSnap = await getDocs(collection(db, 'fiado_accounts'));
  let totalOutstanding = 0;
  allAccountsSnap.forEach((d) => {
    const data = d.data() as FiadoAccount;
    totalOutstanding += Number(data.currentDebt || 0);
  });
  const globalCap = roundMoney((params.config.avgMonthlyIncome * params.config.globalCreditPercent) / 100);
  if (roundMoney(totalOutstanding + amount) > globalCap) {
    throw new Error(
      `Límite global del gimnasio alcanzado (${params.config.globalCreditPercent}% = $${globalCap.toFixed(2)}). Cartera actual: $${totalOutstanding.toFixed(2)}.`
    );
  }

  const periodKey = computePeriodKey(params.modality);
  const txId = `TX_${params.customerId}_${periodKey}`;
  const txRef = doc(db, 'fiado_transactions', txId);
  const accRef = doc(db, 'fiado_accounts', params.customerId);
  const now = new Date().toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const [accSnap, existingTxSnap] = await Promise.all([tx.get(accRef), tx.get(txRef)]);
      if (!accSnap.exists()) {
        throw new Error('La cuenta de fiado del cliente no existe.');
      }
      if (existingTxSnap.exists()) {
        throw new Error(
          `Ya existe un fiado registrado para este cliente en el período ${periodKey}. Protección anti-duplicados activa.`
        );
      }

      const acc = accSnap.data() as FiadoAccount;
      if (acc.creditStatus !== 'activa') {
        throw new Error(`El crédito del cliente está en estado "${acc.creditStatus}". Debe regularizar su deuda.`);
      }
      if (acc.currentDebt > 0 && daysOverdue(acc.paymentDueDate) >= params.config.suspendAfterDays) {
        throw new Error('El cliente tiene retraso vencido; nuevos fiados bloqueados automáticamente.');
      }
      if (
        acc.currentDebt > 0 &&
        acc.activeModality &&
        acc.activeModality !== params.modality &&
        acc.activePeriodKey === periodKey
      ) {
        throw new Error('No se puede cambiar de modalidad para duplicar crédito en el mismo período.');
      }

      const nextDebt = roundMoney(acc.currentDebt + amount);
      if (nextDebt > acc.creditLimit) {
        throw new Error(
          `Límite individual excedido. Límite: $${acc.creditLimit.toFixed(2)}, deuda actual: $${acc.currentDebt.toFixed(2)}, disponible: $${acc.availableCredit.toFixed(2)}.`
        );
      }

      const dueDays = params.modality === 'mensualidad' ? 15 : 7;
      const dueDate = acc.paymentDueDate || addDaysIso(todayIsoDate(), dueDays);

      tx.set(txRef, {
        customerId: params.customerId,
        customerName: acc.customerName,
        type: params.modality,
        amount,
        description: params.customDescription?.trim() || getModalityLabel(params.modality),
        periodKey,
        authorizedBy: params.actorUid,
        authorizedByEmail: params.actorEmail,
        status: 'pendiente',
        createdAt: now,
      });

      tx.update(accRef, {
        currentDebt: nextDebt,
        availableCredit: roundMoney(Math.max(0, acc.creditLimit - nextDebt)),
        paymentDueDate: dueDate,
        activeModality: params.modality,
        activePeriodKey: periodKey,
        updatedAt: now,
      });
    });

    await logAudit(
      params.actorUid,
      params.actorEmail,
      'REGISTER_FIADO',
      params.customerId,
      `Fiado ${params.modality} por $${amount.toFixed(2)} (${periodKey})`
    );
    return txId;
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Missing or insufficient permissions')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `fiado_accounts/${params.customerId}`);
  }
}

export async function registerPaymentAtomic(params: {
  customerId: string;
  amount: number;
  paymentMethod: PaymentMethod;
  notes?: string;
  actorUid: string;
  actorEmail: string;
  actorRole: UserRole;
  config: GymCreditConfig;
}): Promise<string> {
  const cleanAmount = roundMoney(params.amount);
  if (cleanAmount <= 0) {
    throw new Error('El monto del pago debe ser mayor a $0.00.');
  }

  const receiptId = generateReceiptId();
  const paymentRef = doc(collection(db, 'fiado_payments'));
  const accRef = doc(db, 'fiado_accounts', params.customerId);
  const now = new Date().toISOString();

  let customerName = '';

  try {
    await runTransaction(db, async (tx) => {
      const accSnap = await tx.get(accRef);
      if (!accSnap.exists()) {
        throw new Error('La cuenta del cliente no existe.');
      }
      const acc = accSnap.data() as FiadoAccount;
      customerName = acc.customerName;

      if (acc.currentDebt <= 0) {
        throw new Error('Este cliente no tiene deuda pendiente.');
      }
      if (cleanAmount > acc.currentDebt) {
        throw new Error(`El pago ($${cleanAmount.toFixed(2)}) supera la deuda actual ($${acc.currentDebt.toFixed(2)}).`);
      }

      const nextDebt = roundMoney(Math.max(0, acc.currentDebt - cleanAmount));
      const paidInFull = nextDebt === 0;
      const wasOnTime = daysOverdue(acc.paymentDueDate) === 0;

      const nextOnTime = paidInFull && wasOnTime ? acc.onTimePayments + 1 : acc.onTimePayments;
      const nextDelays = paidInFull ? 0 : acc.currentDelays;
      const derived = paidInFull ? deriveLevelFromPayments(nextOnTime, nextDelays) : null;

      const nextLevel = derived ? derived.level : acc.reliabilityLevel;
      const nextTier = derived ? derived.tier : acc.reputationTier;
      const nextLimit = derived
        ? Math.max(acc.creditLimit, params.config.limits[nextLevel] ?? acc.creditLimit)
        : acc.creditLimit;

      tx.set(paymentRef, {
        customerId: params.customerId,
        customerName: acc.customerName,
        amount: cleanAmount,
        paymentMethod: params.paymentMethod,
        receivedBy: params.actorUid,
        receivedByEmail: params.actorEmail,
        receiptId,
        notes: params.notes?.trim() || (paidInFull ? 'Liquidación total de deuda' : 'Abono a fiado'),
        createdAt: now,
      });

      tx.update(accRef, {
        currentDebt: nextDebt,
        creditLimit: nextLimit,
        availableCredit: roundMoney(Math.max(0, nextLimit - nextDebt)),
        creditStatus: paidInFull ? 'activa' : acc.creditStatus,
        paymentDueDate: paidInFull ? null : acc.paymentDueDate,
        activeModality: paidInFull ? null : acc.activeModality,
        activePeriodKey: paidInFull ? null : acc.activePeriodKey,
        lateFeeAppliedForPeriod: paidInFull ? false : acc.lateFeeAppliedForPeriod,
        onTimePayments: nextOnTime,
        currentDelays: nextDelays,
        reliabilityLevel: nextLevel,
        reputationTier: nextTier,
        lastPaymentId: paymentRef.id,
        updatedAt: now,
      });
    });

    // If owner received payment, automatically record real cash income in Alba Finance ledger
    if (params.actorRole === 'owner') {
      await addDoc(collection(db, 'alba_finance_ledger'), {
        kind: 'ingreso',
        category: 'Cobro de fiados',
        amount: cleanAmount,
        status: 'pagado',
        description: `Pago de fiado · ${customerName} (${receiptId})`,
        date: todayIsoDate(),
        linkedPaymentId: paymentRef.id,
        createdBy: params.actorUid,
        createdAt: now,
      });
    }

    await logAudit(
      params.actorUid,
      params.actorEmail,
      'REGISTER_PAYMENT',
      params.customerId,
      `Pago $${cleanAmount.toFixed(2)} (${params.paymentMethod}) · Recibo ${receiptId}`
    );

    return receiptId;
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Missing or insufficient permissions')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `fiado_payments/${paymentRef.id}`);
  }
}

export async function applyLateFeeAtomic(params: {
  customerId: string;
  config: GymCreditConfig;
  actorUid: string;
  actorEmail: string;
}): Promise<void> {
  const accRef = doc(db, 'fiado_accounts', params.customerId);
  const txRef = doc(collection(db, 'fiado_transactions'));
  const now = new Date().toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(accRef);
      if (!snap.exists()) throw new Error('Cuenta no encontrada.');
      const acc = snap.data() as FiadoAccount;
      if (acc.lateFeeAppliedForPeriod) {
        throw new Error('Ya se aplicó el cargo único de mora para esta obligación vencida.');
      }
      const overdue = daysOverdue(acc.paymentDueDate);
      if (overdue < 8) {
        throw new Error('El cargo único de mora solo aplica a partir del día 8 de retraso.');
      }
      const fee = roundMoney(params.config.lateFeeAmount);
      const nextDebt = roundMoney(acc.currentDebt + fee);

      tx.set(txRef, {
        customerId: params.customerId,
        customerName: acc.customerName,
        type: 'mora',
        amount: fee,
        description: `Cargo único por mora (${overdue} días de retraso)`,
        periodKey: acc.activePeriodKey || `MORA-${todayIsoDate()}`,
        authorizedBy: params.actorUid,
        authorizedByEmail: params.actorEmail,
        status: 'pendiente',
        createdAt: now,
      });

      tx.update(accRef, {
        currentDebt: nextDebt,
        availableCredit: roundMoney(Math.max(0, acc.creditLimit - nextDebt)),
        creditStatus: overdue > 30 ? 'mora_grave' : 'bloqueada',
        currentDelays: acc.currentDelays + 1,
        reputationTier: 'bronce',
        lateFeeAppliedForPeriod: true,
        updatedAt: now,
      });
    });

    await logAudit(
      params.actorUid,
      params.actorEmail,
      'APPLY_LATE_FEE',
      params.customerId,
      `Cargo único de mora $${params.config.lateFeeAmount.toFixed(2)}`
    );
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Missing or insufficient permissions')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `fiado_accounts/${params.customerId}`);
  }
}

export async function forgiveDebtAtomic(params: {
  customerId: string;
  amount: number;
  reason: string;
  actorUid: string;
  actorEmail: string;
}): Promise<void> {
  if (!params.reason.trim() || params.reason.trim().length < 6) {
    throw new Error('Debes indicar un motivo claro y auditable para condonar una deuda.');
  }
  const cleanAmount = roundMoney(params.amount);
  if (cleanAmount <= 0) throw new Error('El monto a condonar debe ser mayor a $0.00.');

  const accRef = doc(db, 'fiado_accounts', params.customerId);
  const txRef = doc(collection(db, 'fiado_transactions'));
  const now = new Date().toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(accRef);
      if (!snap.exists()) throw new Error('Cuenta no encontrada.');
      const acc = snap.data() as FiadoAccount;
      const applied = Math.min(cleanAmount, acc.currentDebt);
      if (applied <= 0) throw new Error('El cliente no tiene deuda pendiente para condonar.');
      const nextDebt = roundMoney(Math.max(0, acc.currentDebt - applied));

      tx.set(txRef, {
        customerId: params.customerId,
        customerName: acc.customerName,
        type: 'condonacion',
        amount: applied,
        description: `Condonación autorizada: ${params.reason.trim()}`,
        periodKey: acc.activePeriodKey || `COND-${todayIsoDate()}`,
        authorizedBy: params.actorUid,
        authorizedByEmail: params.actorEmail,
        reason: params.reason.trim(),
        status: 'condonada',
        createdAt: now,
      });

      tx.update(accRef, {
        currentDebt: nextDebt,
        availableCredit: roundMoney(Math.max(0, acc.creditLimit - nextDebt)),
        creditStatus: nextDebt === 0 ? 'activa' : acc.creditStatus,
        paymentDueDate: nextDebt === 0 ? null : acc.paymentDueDate,
        activeModality: nextDebt === 0 ? null : acc.activeModality,
        activePeriodKey: nextDebt === 0 ? null : acc.activePeriodKey,
        lateFeeAppliedForPeriod: nextDebt === 0 ? false : acc.lateFeeAppliedForPeriod,
        updatedAt: now,
      });
    });

    await logAudit(
      params.actorUid,
      params.actorEmail,
      'DEBT_FORGIVENESS',
      params.customerId,
      `Condonación de $${cleanAmount.toFixed(2)} · Motivo: ${params.reason.trim()}`
    );
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Missing or insufficient permissions')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `fiado_accounts/${params.customerId}`);
  }
}

export async function submitExtensionRequest(params: {
  customerId: string;
  customerName: string;
  requestedDays: number;
  reason: string;
  currentDueDate: string | null;
}): Promise<void> {
  try {
    await addDoc(collection(db, 'extension_requests'), {
      customerId: params.customerId,
      customerName: params.customerName,
      requestedDays: Math.min(14, Math.max(1, params.requestedDays)),
      reason: params.reason.trim(),
      currentDueDate: params.currentDueDate,
      status: 'pendiente',
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'extension_requests');
  }
}

export async function reviewExtensionRequest(params: {
  requestId: string;
  customerId: string;
  requestedDays: number;
  currentDueDate: string | null;
  decision: 'aprobada' | 'rechazada';
  actorUid: string;
  actorEmail: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, 'extension_requests', params.requestId), {
    status: params.decision,
    reviewedBy: params.actorUid,
    reviewedAt: now,
  });

  if (params.decision === 'aprobada') {
    const newDueDate = addDaysIso(params.currentDueDate || todayIsoDate(), params.requestedDays);
    batch.update(doc(db, 'fiado_accounts', params.customerId), {
      paymentDueDate: newDueDate,
      creditStatus: 'activa',
      updatedAt: now,
    });
  }

  try {
    await batch.commit();
    await logAudit(
      params.actorUid,
      params.actorEmail,
      'EXTENSION_REVIEW',
      params.customerId,
      `Prórroga ${params.decision} (+${params.requestedDays} días)`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `extension_requests/${params.requestId}`);
  }
}

export async function updateAccountAdminControls(params: {
  customerId: string;
  creditLimit: number;
  reliabilityLevel: ReliabilityLevel;
  reputationTier: ReputationTier;
  creditStatus: CreditStatus;
  currentDebt: number;
  actorUid: string;
  actorEmail: string;
}): Promise<void> {
  const now = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'fiado_accounts', params.customerId), {
      creditLimit: roundMoney(Math.max(0, params.creditLimit)),
      availableCredit: roundMoney(Math.max(0, params.creditLimit - params.currentDebt)),
      reliabilityLevel: params.reliabilityLevel,
      reputationTier: params.reputationTier,
      creditStatus: params.creditStatus,
      updatedAt: now,
    });
    await logAudit(
      params.actorUid,
      params.actorEmail,
      'UPDATE_ACCOUNT_LIMITS',
      params.customerId,
      `Límite: $${params.creditLimit.toFixed(2)} · Nivel: ${params.reliabilityLevel} · Estado: ${params.creditStatus}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `fiado_accounts/${params.customerId}`);
  }
}

export async function updateUserRole(params: {
  targetUid: string;
  newRole: UserRole;
  actorUid: string;
  actorEmail: string;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', params.targetUid), {
      role: params.newRole,
      updatedAt: new Date().toISOString(),
    });
    await logAudit(
      params.actorUid,
      params.actorEmail,
      'UPDATE_ROLE',
      params.targetUid,
      `Rol actualizado a ${params.newRole}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${params.targetUid}`);
  }
}

export async function addFinanceLedgerEntry(
  entry: Omit<FinanceLedgerEntry, 'id' | 'createdAt'>
): Promise<void> {
  try {
    await addDoc(collection(db, 'alba_finance_ledger'), {
      ...entry,
      amount: roundMoney(entry.amount),
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'alba_finance_ledger');
  }
}

export async function markLedgerEntryPaid(entryId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'alba_finance_ledger', entryId), {
      status: 'pagado',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `alba_finance_ledger/${entryId}`);
  }
}

export async function saveCreditConfig(config: GymCreditConfig, actorUid: string, actorEmail: string): Promise<void> {
  try {
    await setDoc(doc(db, 'gym_credit_config', 'default'), {
      ...config,
      updatedAt: new Date().toISOString(),
    });
    await logAudit(actorUid, actorEmail, 'UPDATE_CREDIT_CONFIG', 'default', 'Configuración de tarifas y límites actualizada');
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'gym_credit_config/default');
  }
}

export async function saveDistributionConfig(config: FinanceDistributionConfig): Promise<void> {
  try {
    await setDoc(doc(db, 'alba_finance_settings', 'distribution'), {
      ...config,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'alba_finance_settings/distribution');
  }
}

export async function logCollectionReminder(params: {
  account: FiadoAccount;
  channel: 'whatsapp' | 'in_app' | 'email';
  stage: string;
  message: string;
  sentBy: string;
}): Promise<void> {
  if (params.account.currentDebt <= 0) {
    throw new Error('El cliente ya pagó su saldo. No se envían recordatorios innecesarios.');
  }
  try {
    await addDoc(collection(db, 'collection_reminders'), {
      customerId: params.account.customerId,
      customerName: params.account.customerName,
      customerPhone: params.account.customerPhone,
      channel: params.channel,
      stage: params.stage,
      amountDue: params.account.currentDebt,
      dueDate: params.account.paymentDueDate,
      message: params.message,
      sentBy: params.sentBy,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'collection_reminders');
  }
}

export async function ensureDefaultCreditConfig(): Promise<GymCreditConfig> {
  const ref = doc(db, 'gym_credit_config', 'default');
  const snap = await getDoc(ref);
  if (snap.exists()) return snap.data() as GymCreditConfig;
  return DEFAULT_CREDIT_CONFIG;
}
