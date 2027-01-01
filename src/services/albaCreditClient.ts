import { auth } from '../firebase';

async function getBearerToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Debes iniciar sesión primero.');
  return user.getIdToken();
}

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getBearerToken();
  const res = await fetch(`/api/alba-credit${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `Error ${res.status} en Alba Credit API.`);
  }
  return body as T;
}

export const albaCreditApi = {
  getLatestBcvQuote(usdCents?: number, forceRefresh = false) {
    const params = new URLSearchParams();
    if (usdCents !== undefined) params.set('usdCents', String(usdCents));
    if (forceRefresh) params.set('refresh', '1');
    const q = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{
      available: boolean;
      verificationStatus: string;
      rate: number | null;
      effectiveDate: string | null;
      nextRate?: number | null;
      nextEffectiveDate?: string | null;
      fetchedAt?: string | null;
      source?: string | null;
      obsoleta?: boolean;
      usedWeekendHolidayFallback?: boolean;
      vesCents: number | null;
      warning?: string;
    }>(`/bcv/latest${q}`);
  },

  syncBcvRate(payload?: { manualRate?: number; effectiveDate?: string; secondarySourceRate?: number }) {
    return apiRequest('/bcv/sync', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  approveBcvRate(rateId: string) {
    return apiRequest(`/bcv/${encodeURIComponent(rateId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  submitCashPaymentReport(payload: {
    serviceModality: 'sesion' | 'semana' | 'mensualidad';
    servicePeriodKey: string;
    bankAccountId: string;
    originBank: string;
    referenceNumber: string;
    reportedAmountVesCents: number;
    bonusAppliedCents?: number;
    paymentDate: string;
    receiptImageDataUrl: string;
    idempotencyKey: string;
  }) {
    return apiRequest('/payments/report-cash', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  originateContract(payload: {
    customerId?: string;
    serviceModality: 'sesion' | 'semana' | 'mensualidad';
    servicePeriodKey: string;
    cashPriceCents: number;
    bonusAppliedCents?: number;
    installmentCount: number;
    dueDates: string[];
    acceptedByCustomerAt: string;
    idempotencyKey: string;
  }) {
    return apiRequest('/contracts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitPaymentReport(payload: {
    installmentId: string;
    bankAccountId: string;
    originBank: string;
    referenceNumber: string;
    reportedAmountVesCents: number;
    bonusAppliedCents?: number;
    paymentDate: string;
    receiptImageDataUrl: string;
    idempotencyKey: string;
  }) {
    return apiRequest('/payments/report', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  confirmPaymentReport(reportId: string, confirmedUsdCents?: number) {
    return apiRequest(`/payments/${encodeURIComponent(reportId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify(confirmedUsdCents ? { confirmedUsdCents } : {}),
    });
  },

  rejectPaymentReport(reportId: string, reason: string) {
    return apiRequest(`/payments/${encodeURIComponent(reportId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  reversePaymentReport(reportId: string, reason: string) {
    return apiRequest(`/payments/${encodeURIComponent(reportId)}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  submitBatchPaymentReport(payload: {
    installmentIds: string[];
    bankAccountId: string;
    originBank: string;
    referenceNumber: string;
    reportedAmountVesCents: number;
    bonusAppliedCents?: number;
    paymentDate: string;
    receiptImageDataUrl: string;
    idempotencyKey: string;
  }) {
    return apiRequest('/payments/report-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runScheduledReminders() {
    return apiRequest<{ sentCount: number; skippedCount: number; evaluatedAt: string }>('/collections/run-reminders', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  importBankStatement(rows: { date: string; reference: string; amountVesCents: number; description: string }[]) {
    return apiRequest<{ importedCount: number; suggestedMatches: number }>('/bank-reconciliation/import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    });
  },

  getBonusBudgetStatus() {
    return apiRequest<{
      month: string;
      prevMonthIncomeCents: number;
      budgetPercent: number;
      monthlyBudgetCents: number;
      usedThisMonthCents: number;
      remainingBudgetCents: number;
      budgetExhausted: boolean;
    }>('/bonus/budget-status');
  },

  submitCreditRequest(payload: {
    serviceModality: 'sesion' | 'semana' | 'mensualidad';
    servicePeriodKey: string;
    installmentCount: number;
    dueDates: string[];
    estimatedTotalUsdCents: number;
    bonusReservedCents?: number;
  }) {
    return apiRequest<{ id: string; bonusReservedCents: number; budgetExhausted?: boolean }>('/credit-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  rejectCreditRequest(requestId: string, reason: string) {
    return apiRequest<{ status: string }>(`/credit-requests/${encodeURIComponent(requestId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  recordCashSale(payload: {
    customerId: string;
    serviceName: string;
    amountUsdCents: number;
    paymentMethod: string;
  }) {
    return apiRequest<{
      receiptId: string;
      pointsEarned: number;
      tierId: string;
      upgraded: boolean;
      bonusBalanceCents: number;
    }>('/sales/cash', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
