import { auth, getAppCheckTokenSafe } from '../firebase';

async function getBearerToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Debes iniciar sesión primero.');
  return user.getIdToken();
}

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const [token, appCheckToken] = await Promise.all([
    getBearerToken(),
    getAppCheckTokenSafe(),
  ]);
  const res = await fetch(`/api/alba-credit${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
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
    offerId?: string;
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
    contractAccepted?: boolean;
  }) {
    return apiRequest<{
      id: string;
      bonusReservedCents: number;
      downPaymentPercent: number;
      downPaymentCents: number;
      financedPrincipalCents: number;
      totalFinancedCents: number;
      budgetExhausted?: boolean;
    }>('/credit-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  approveCreditRequest(requestId: string) {
    return apiRequest<{
      id: string;
      status: string;
      downPaymentPercent: number;
      downPaymentCents: number;
      downPaymentExpiresAt: string;
    }>(`/credit-requests/${encodeURIComponent(requestId)}/approve`, {
      method: 'POST',
    });
  },

  reportDownPayment(payload: {
    creditRequestId: string;
    bankAccountId: string;
    originBank: string;
    referenceNumber: string;
    reportedAmountVesCents: number;
    paymentDate: string;
    receiptImageDataUrl: string;
    idempotencyKey: string;
  }) {
    return apiRequest<{ id: string; status: string; paymentKind: string }>('/payments/report-downpayment', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  expireOverdueDownPayments(nowIso?: string) {
    return apiRequest<{ ok: boolean; expiredCount: number }>('/credit-requests/expire-overdue', {
      method: 'POST',
      body: JSON.stringify(nowIso ? { nowIso } : {}),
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
    serviceModality?: 'sesion' | 'semana' | 'mensualidad';
    amountUsdCents: number;
    paymentMethod: string;
    idempotencyKey?: string;
    offerId?: string;
    customAmountMode?: boolean;
    customReason?: string;
  }) {
    return apiRequest<{
      receiptId?: string;
      pointsEarned?: number;
      tierId?: string;
      upgraded?: boolean;
      bonusBalanceCents?: number;
      pendingOwnerApproval?: boolean;
      reportId?: string;
      message?: string;
    }>('/sales/cash', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createExpense(payload: {
    amountUsdCents: number;
    category: string;
    method: string;
    date: string;
    description?: string;
    receiptImageDataUrl?: string;
    recurringMonthly?: boolean;
    hasInvoice?: boolean;
    invoiceNumber?: string;
    idempotencyKey?: string;
  }) {
    return apiRequest<{ id: string; amountUsdCents: number; status: string }>('/finance/expenses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reverseLedgerEntry(entryId: string, reason: string) {
    return apiRequest<{ id: string; reversedEntryId: string; amountUsdCents: number }>(
      `/finance/ledger/${encodeURIComponent(entryId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  getFinanceSummary(from?: string, to?: string) {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{
      date: string;
      cashInBoxCents: number;
      pendingConfirmCents: number;
      periodIncomeCents: number;
      periodExpenseCents: number;
      periodReversalCents: number;
      periodNetCents: number;
      monthlyRecurringCents: number;
      updatedAt: string;
    }>(`/finance/summary${suffix}`);
  },

  previewBackfill() {
    return apiRequest<{
      dryRun: boolean;
      missingCount: number;
      totalMissingUsdCents: number;
      items: Array<{
        id: string;
        origin: string;
        category: string;
        customerName: string;
        amountUsdCents: number;
        date: string;
        description: string;
      }>;
    }>('/finance/backfill-preview', { method: 'POST' });
  },

  applyBackfill() {
    return apiRequest<{ applied: boolean; writtenCount: number; skippedCount: number }>(
      '/finance/backfill-apply',
      { method: 'POST' }
    );
  },

  checkReconcile() {
    return apiRequest<{
      checkedAt: string;
      balanced: boolean;
      differenceCount: number;
      differences: Array<{
        code: string;
        severity: 'alta' | 'media';
        title: string;
        detail: string;
        expectedCents?: number;
        actualCents?: number;
        targetId?: string;
      }>;
    }>('/finance/reconcile-check');
  },

  runDailyCron() {
    return apiRequest<{
      ok: boolean;
      date: string;
      markedOverdue: number;
      recurringCreated: number;
      bcvStatus: string;
    }>('/finance/cron/daily', { method: 'POST' });
  },

  getCashierExpected(date?: string) {
    const suffix = date ? `?date=${encodeURIComponent(date)}` : '';
    return apiRequest<{
      date: string;
      totalExpectedCents: number;
      byMethod: Record<string, number>;
    }>(`/cashier/expected${suffix}`);
  },

  // Compliance & Collections
  getComplianceConfig() {
    return apiRequest<{
      config: {
        reminderDaysBefore: number[];
        dayBlockNewCreditAndBonus: number;
        dayFixedFeeAndGymPause: number;
        fixedLateFeeUsdCents: number;
        dayPointsPenalty: number;
        pointsPenaltyPercent: number;
        dayTierDowngrade: number;
        dayFormalNoticeAndSuspend: number;
        dayCashOnlyAndOwnerReview: number;
        bronzeRequiresFirstInstallmentUpfront: boolean;
        bronzeMaxActiveCredits: number;
      };
    }>('/compliance/config');
  },

  updateComplianceConfig(payload: Record<string, unknown>) {
    return apiRequest<{ config: Record<string, unknown> }>('/compliance/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  evaluateCompliance(todayIso?: string) {
    return apiRequest<{
      ok: boolean;
      date: string;
      markedOverdue: number;
      fixedFeesApplied: number;
      remindersSent: number;
      pointsPenalized: number;
      tiersDowngraded: number;
      formalNoticesSent: number;
      ownerReviewsFlagged: number;
      agreementsBreached: number;
      autoLegalSent: false;
    }>('/compliance/evaluate', {
      method: 'POST',
      body: JSON.stringify(todayIso ? { todayIso } : {}),
    });
  },

  proposePaymentAgreement(payload: {
    promisedDate: string;
    proposedAmountUsdCents?: number;
    note?: string;
    customerId?: string;
  }) {
    return apiRequest<{
      id: string;
      customerId: string;
      promisedDate: string;
      status: string;
    }>('/compliance/agreements', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reviewPaymentAgreement(agreementId: string, decision: 'aprobado' | 'rechazado', reason?: string) {
    return apiRequest<{ ok: boolean; id: string; status: string }>(
      `/compliance/agreements/${encodeURIComponent(agreementId)}/review`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, reason }),
      }
    );
  },

  waiveCompliance(payload: { customerId: string; reason: string; restoreCredit?: boolean }) {
    return apiRequest<{
      ok: boolean;
      customerId: string;
      waivedFeeCentsTotal: number;
      waivedCount: number;
      gymAccessStatus: 'al_dia';
    }>('/compliance/waive', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  checkGymAccess(query: string) {
    return apiRequest<{
      results: Array<{
        uid: string;
        fullName: string;
        idNumber: string;
        gymAccessStatus: 'al_dia' | 'en_pausa';
      }>;
    }>(`/compliance/access-check?q=${encodeURIComponent(query)}`);
  },

  getComplianceDossier(customerId: string) {
    return apiRequest<{
      generatedAt: string;
      customer: Record<string, unknown>;
      profile: Record<string, unknown> | null;
      contracts: Array<Record<string, unknown>>;
      installments: Array<Record<string, unknown>>;
      paymentReports: Array<Record<string, unknown>>;
      agreements: Array<Record<string, unknown>>;
      complianceEvents: Array<Record<string, unknown>>;
      note: string;
    }>(`/compliance/dossier/${encodeURIComponent(customerId)}`);
  },

  checkInClient(customerId: string) {
    return apiRequest<{
      allowed: boolean;
      gymAccessStatus: 'al_dia' | 'en_pausa';
      sessionDeducted: boolean;
      usesRemaining?: number;
      daysLeft?: number;
      reason?: string;
    }>(`/compliance/check-in/${encodeURIComponent(customerId)}`, {
      method: 'POST',
    });
  },

  getMembershipAdminSummary() {
    return apiRequest<{
      date: string;
      totalClients: number;
      active: number;
      expiringIn3Days: number;
      expired: number;
      withDebt: number;
    }>('/memberships/admin-summary');
  },

  getMembershipAdminList(params: {
    filter?: 'all' | 'active' | 'expiring_3d' | 'expired' | 'with_debt';
    q?: string;
    page?: number;
    pageSize?: number;
  }) {
    const qs = new URLSearchParams();
    if (params.filter) qs.set('filter', params.filter);
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return apiRequest<{
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      items: Array<{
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
      }>;
    }>(`/memberships/admin-list?${qs.toString()}`);
  },

  getMyMembership() {
    return apiRequest<{
      snapshot: import('../../shared/albaCredit/membershipEngine').ComputedMembershipSnapshot;
      adjustments: import('../../shared/albaCredit/membershipEngine').MembershipAdjustmentRecord[];
      serverNowIso: string;
    }>('/memberships/me');
  },

  getClosedCalendar(year?: number) {
    const qs = year ? `?year=${year}` : '';
    return apiRequest<{
      serverTodayCaracas: string;
      year: number;
      defaultClosedDates: Record<string, string>;
      config: import('../../shared/albaCredit/membershipEngine').GymClosedCalendarConfig;
      gymClosedToday: boolean;
      closedTodayReason: string | null;
    }>(`/memberships/closed-calendar${qs}`);
  },

  updateClosedCalendar(payload: import('../../shared/albaCredit/membershipEngine').GymClosedCalendarConfig) {
    return apiRequest<import('../../shared/albaCredit/membershipEngine').GymClosedCalendarConfig>(
      '/memberships/closed-calendar',
      { method: 'PUT', body: JSON.stringify(payload) }
    );
  },

  previewGymClosure(dateIso: string) {
    return apiRequest<{
      date: string;
      closureId: string;
      alreadyApplied: boolean;
      affectedCount: number;
      sample: Array<{ uid: string; fullName: string; plan: string }>;
    }>(`/memberships/closure-preview?date=${encodeURIComponent(dateIso)}`);
  },

  closeGymForDate(payload: { date: string; reason: string }) {
    return apiRequest<{
      id: string;
      date: string;
      reason: string;
      affectedCount: number;
      createdAt: string;
    }>('/memberships/close-gym', { method: 'POST', body: JSON.stringify(payload) });
  },

  undoGymClosure(dateIso: string) {
    return apiRequest<{ undone: boolean; date: string; revertedCount: number }>(
      `/memberships/close-gym/${encodeURIComponent(dateIso)}/undo`,
      { method: 'POST' }
    );
  },

  listGymClosures() {
    return apiRequest<{
      items: Array<{
        id: string;
        date: string;
        reason: string;
        affectedCount: number;
        actorEmail: string;
        createdAt: string;
        undoneAt?: string | null;
      }>;
    }>('/memberships/closures');
  },

  adjustClientMembershipDays(customerId: string, payload: { deltaDays: number; reason: string }) {
    return apiRequest<{
      adjustment: import('../../shared/albaCredit/membershipEngine').MembershipAdjustmentRecord;
      snapshot: import('../../shared/albaCredit/membershipEngine').ComputedMembershipSnapshot;
    }>(`/memberships/${encodeURIComponent(customerId)}/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getClientMembershipHistory(customerId: string) {
    return apiRequest<{
      customerId: string;
      snapshot: import('../../shared/albaCredit/membershipEngine').ComputedMembershipSnapshot;
      adjustments: import('../../shared/albaCredit/membershipEngine').MembershipAdjustmentRecord[];
      activations: import('../../shared/albaCredit/membershipEngine').MembershipActivationRecord[];
    }>(`/memberships/${encodeURIComponent(customerId)}/history`);
  },

  previewMembershipRecalculate() {
    return apiRequest<{
      serverTodayCaracas: string;
      totalActive: number;
      changedCount: number;
      items: Array<{
        uid: string;
        fullName: string;
        plan: string;
        startDate: string;
        before: { endDate: string | null; daysLeft: number };
        after: { endDate: string | null; daysLeft: number };
        gainedDays: number;
      }>;
    }>('/memberships/recalculate-preview');
  },

  applyMembershipRecalculate() {
    return apiRequest<{ applied: boolean; updated: number; serverTodayCaracas: string }>(
      '/memberships/recalculate-apply',
      { method: 'POST' }
    );
  },

  getActivitySummary(params?: { category?: string; page?: number; pageSize?: number }) {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const q = qs.toString();
    return apiRequest<{
      serverTodayCaracas: string;
      currentMonth: string;
      pendingItems: Array<{
        id: string;
        pendingType: 'pago_en_revision' | 'cuota_vencida' | 'cuota_pendiente' | 'acuerdo_activo';
        title: string;
        subtitle: string;
        amountUsdCents: number;
        caracasDate: string;
        monthKey: string;
        statusLabel: string;
        tone: 'danger' | 'warning' | 'info';
        sourceId: string;
        installmentId?: string;
        item?: ClientActivityItemDto;
      }>;
      monthTotalPaidUsdCents: number;
      monthTotalCount: number;
      hasHistory: boolean;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      items: ClientActivityItemDto[];
    }>(`/activity/summary${q ? `?${q}` : ''}`);
  },

  getActivityMonths() {
    return apiRequest<{
      serverTodayCaracas: string;
      currentMonth: string;
      years: Array<{
        year: number;
        totalCount: number;
        totalPaidUsdCents: number;
        months: Array<{
          monthKey: string;
          year: number;
          month: number;
          count: number;
          totalPaidUsdCents: number;
        }>;
      }>;
    }>('/activity/months');
  },

  getActivityItems(params: {
    month?: string;
    from?: string;
    to?: string;
    category?: string;
    q?: string;
    page?: number;
    pageSize?: number;
    exportAll?: boolean;
  }) {
    const qs = new URLSearchParams();
    if (params.month) qs.set('month', params.month);
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.category) qs.set('category', params.category);
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.exportAll) qs.set('exportAll', '1');
    return apiRequest<{
      serverTodayCaracas: string;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      totalPaidUsdCents: number;
      items: ClientActivityItemDto[];
    }>(`/activity/items?${qs.toString()}`);
  },

  getAvailableOffers(customerId?: string) {
    const qs = customerId ? `?customerId=${encodeURIComponent(customerId)}` : '';
    return apiRequest<{
      serverTodayCaracas: string;
      items: AvailableOfferDto[];
    }>(`/offers/available${qs}`);
  },

  getAdminOffers() {
    return apiRequest<{
      serverTodayCaracas: string;
      items: AdminOfferDto[];
    }>('/offers/admin');
  },

  createOffer(payload: OfferFormPayload) {
    return apiRequest<AdminOfferDto>('/offers', { method: 'POST', body: JSON.stringify(payload) });
  },

  updateOffer(offerId: string, payload: OfferFormPayload) {
    return apiRequest<AdminOfferDto>(`/offers/${encodeURIComponent(offerId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  toggleOfferPause(offerId: string) {
    return apiRequest<{ id: string; paused: boolean }>(`/offers/${encodeURIComponent(offerId)}/toggle-pause`, {
      method: 'POST',
    });
  },

  duplicateOffer(offerId: string) {
    return apiRequest<AdminOfferDto>(`/offers/${encodeURIComponent(offerId)}/duplicate`, {
      method: 'POST',
    });
  },

  // A. Fiscal (Finanzas -> Impuestos)
  getFiscalSummary(params: { mode?: 'mensual' | 'anual'; year?: string; month?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.mode) qs.set('mode', params.mode);
    if (params.year) qs.set('year', params.year);
    if (params.month) qs.set('month', params.month);
    const q = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{
      serverTodayCaracas: string;
      config: import('../../shared/albaCredit/fiscalInflationEngine').FiscalConfig;
      obligations: import('../../shared/albaCredit/fiscalInflationEngine').FiscalObligation[];
      ledger: ReturnType<typeof import('../../shared/albaCredit/fiscalInflationEngine').computeFiscalLedger>;
    }>(`/fiscal/summary${q}`);
  },

  updateFiscalConfig(payload: Partial<import('../../shared/albaCredit/fiscalInflationEngine').FiscalConfig>) {
    return apiRequest<{ ok: boolean; config: import('../../shared/albaCredit/fiscalInflationEngine').FiscalConfig }>(
      '/fiscal/config',
      { method: 'PUT', body: JSON.stringify(payload) }
    );
  },

  updateFiscalObligations(obligations: import('../../shared/albaCredit/fiscalInflationEngine').FiscalObligation[]) {
    return apiRequest<{ ok: boolean; obligations: import('../../shared/albaCredit/fiscalInflationEngine').FiscalObligation[] }>(
      '/fiscal/obligations',
      { method: 'PUT', body: JSON.stringify({ obligations }) }
    );
  },

  // B. Inflación (Finanzas -> Inflación)
  getInflationSummary() {
    return apiRequest<{
      serverTodayCaracas: string;
      inpcSeries: import('../../shared/albaCredit/fiscalInflationEngine').InpcRecord[];
      metrics: ReturnType<typeof import('../../shared/albaCredit/fiscalInflationEngine').computeInflationMetrics>;
    }>('/inflation/summary');
  },

  syncInpcBcv() {
    return apiRequest<{
      synced: boolean;
      fallbackRequired?: boolean;
      message?: string;
      record?: import('../../shared/albaCredit/fiscalInflationEngine').InpcRecord;
    }>('/inflation/inpc/sync', { method: 'POST', body: JSON.stringify({}) });
  },

  saveManualInpc(payload: { month: string; value: number; note?: string }) {
    return apiRequest<{ ok: boolean; record: import('../../shared/albaCredit/fiscalInflationEngine').InpcRecord }>(
      '/inflation/inpc/manual',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  recordVesUsage(payload: {
    ledgerId: string;
    usedVesCents: number;
    usedDate: string;
    destination: 'gasto' | 'cambio_divisas' | 'otro';
    note?: string;
  }) {
    return apiRequest<{
      ok: boolean;
      usage: import('../../shared/albaCredit/fiscalInflationEngine').VesUsageRecord;
      remainingVesCents: number;
    }>('/inflation/ves-usage', { method: 'POST', body: JSON.stringify(payload) });
  },
};

export interface OfferFormPayload {
  name: string;
  serviceModality: 'mensualidad' | 'semana' | 'sesion';
  specialPriceUsdCents: number;
  durationDays: number;
  startDate: string;
  endDate: string;
  audienceType: 'all' | 'tier' | 'clients';
  targetTierId?: 'bronce' | 'plata' | 'oro' | 'platino' | null;
  targetClientIds?: string[];
  maxUsesPerClient: number;
  note?: string;
}

export interface AvailableOfferDto {
  id: string;
  name: string;
  serviceModality: 'mensualidad' | 'semana' | 'sesion';
  regularPriceUsdCents: number;
  specialPriceUsdCents: number;
  savingsUsdCents: number;
  durationDays: number;
  startDate: string;
  endDate: string;
  note: string;
  remainingUses: number;
  maxUsesPerClient: number;
}

export interface AdminOfferDto extends OfferFormPayload {
  id: string;
  regularPriceUsdCents: number;
  paused: boolean;
  totalUsesCount: number;
  computedStatus?: 'activa' | 'programada' | 'vencida' | 'pausada';
  createdAt: string;
}

export interface ClientActivityItemDto {
  id: string;
  sourceType: 'payment_report' | 'credit_contract' | 'membership_adjustment';
  kind: 'cuota' | 'contado' | 'credito' | 'ajuste';
  title: string;
  subtitle: string;
  service: string;
  serviceModality: 'mensualidad' | 'semana' | 'sesion' | null;
  servicePeriodKey: string | null;
  referenceNumber: string;
  originBank: string;
  paymentKind: string;
  installmentId: string | null;
  amountUsdCents: number;
  amountVesCents: number;
  appliedBcvRate: number | null;
  appliedBcvEffectiveDate: string | null;
  status: string;
  statusLabel: string;
  isConfirmedPayment: boolean;
  rejectionReason: string | null;
  caracasDate: string;
  monthKey: string;
  createdAt: string;
}
