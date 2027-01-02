// =========================================================================
// SINGLE SOURCE OF TRUTH: ALBA FITNESS MEMBERSHIP ENGINE (ESM Runtime)
// Imported directly by server/albaCreditApi.js (Node 22) AND re-exported
// with full TypeScript types by shared/albaCredit/membershipEngine.ts.
// =========================================================================

export const DEFAULT_GYM_CLOSED_CONFIG = {
  extraClosedDates: [],
  removedDefaultClosedDates: [],
  weeklyClosedDays: [],
};

export function formatCaracasTodayIso(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const y = parts.find((p) => p.type === 'year')?.value || '2027';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function parseIsoParts(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return { year: y || 2027, month: m || 1, day: d || 1 };
}

export function toIsoDate(year, month, day) {
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function addDaysIso(isoDate, days) {
  const { year, month, day } = parseIsoParts(isoDate);
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffDaysIso(fromIso, toIso) {
  const a = Date.parse(`${String(fromIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(toIso).slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

export function getDayOfWeekUtc(isoDate) {
  const { year, month, day } = parseIsoParts(isoDate);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
}

export function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0, 12, 0, 0)).getUTCDate();
}

/**
 * Anonymous Gregorian algorithm (Meeus/Jones/Butcher) for Easter Sunday.
 * 2027 -> 2027-03-28 -> Carnival Mon 2027-02-08, Tue 2027-02-09.
 */
export function computeEasterSundayIso(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toIsoDate(year, month, day);
}

export function getCarnivalDatesForYear(year) {
  const easter = computeEasterSundayIso(year);
  return {
    monday: addDaysIso(easter, -48),
    tuesday: addDaysIso(easter, -47),
  };
}

export function getDefaultClosedDatesForYear(year) {
  const carnival = getCarnivalDatesForYear(year);
  return {
    [`${year}-01-01`]: 'Año Nuevo (1 de enero)',
    [carnival.monday]: 'Lunes de Carnaval',
    [carnival.tuesday]: 'Martes de Carnaval',
    [`${year}-12-24`]: 'Nochebuena (24 de diciembre)',
    [`${year}-12-25`]: 'Navidad (25 de diciembre)',
    [`${year}-12-31`]: 'Fin de Año (31 de diciembre)',
  };
}

export function getClosedDayReason(isoDate, config = DEFAULT_GYM_CLOSED_CONFIG) {
  const d = String(isoDate).slice(0, 10);
  const removed = new Set(config?.removedDefaultClosedDates || []);
  const extra = new Set(config?.extraClosedDates || []);

  if (extra.has(d)) {
    return 'Gimnasio cerrado (fecha especial)';
  }

  const { year } = parseIsoParts(d);
  const defaults = getDefaultClosedDatesForYear(year);
  if (defaults[d] && !removed.has(d)) {
    return defaults[d];
  }

  const weekly = Array.isArray(config?.weeklyClosedDays) ? config.weeklyClosedDays : [];
  if (weekly.length > 0) {
    const dow = getDayOfWeekUtc(d);
    if (weekly.includes(dow)) {
      const names = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
      return `Cierre semanal (${names[dow]})`;
    }
  }

  return null;
}

export function isGymClosedDate(isoDate, config = DEFAULT_GYM_CLOSED_CONFIG) {
  return getClosedDayReason(isoDate, config) !== null;
}

export function nextOpenDate(isoDate, config = DEFAULT_GYM_CLOSED_CONFIG) {
  let cursor = String(isoDate).slice(0, 10);
  for (let guard = 0; guard < 366; guard++) {
    if (!isGymClosedDate(cursor, config)) return cursor;
    cursor = addDaysIso(cursor, 1);
  }
  return cursor;
}

export function shiftByOpenDays(fromIso, deltaOpenDays, config = DEFAULT_GYM_CLOSED_CONFIG) {
  let cursor = String(fromIso).slice(0, 10);
  if (deltaOpenDays === 0) return cursor;

  const step = deltaOpenDays > 0 ? 1 : -1;
  let remaining = Math.abs(deltaOpenDays);
  for (let guard = 0; guard < 1500 && remaining > 0; guard++) {
    cursor = addDaysIso(cursor, step);
    if (!isGymClosedDate(cursor, config)) {
      remaining -= 1;
    }
  }
  return cursor;
}

export function countOpenDaysInclusive(startIso, endIso, config = DEFAULT_GYM_CLOSED_CONFIG) {
  const s = String(startIso).slice(0, 10);
  const e = String(endIso).slice(0, 10);
  if (s > e) return 0;
  const totalCalendar = diffDaysIso(s, e);
  if (totalCalendar > 2000) return totalCalendar;
  let count = 0;
  let cursor = s;
  for (let i = 0; i <= totalCalendar; i++) {
    if (!isGymClosedDate(cursor, config)) count += 1;
    cursor = addDaysIso(cursor, 1);
  }
  return count;
}

/**
 * Real calendar month base end date (before closed-day extensions):
 * - 15 ene -> 14 feb
 * - 31 ene -> 28 feb (normal) or 29 feb (leap)
 */
export function computeCalendarMonthBaseEndDate(startIso) {
  const { year, month, day } = parseIsoParts(startIso);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const maxDayNextMonth = daysInMonth(nextYear, nextMonth);

  if (day > maxDayNextMonth) {
    return toIsoDate(nextYear, nextMonth, maxDayNextMonth);
  }
  return addDaysIso(toIsoDate(nextYear, nextMonth, day), -1);
}

/**
 * Computes end date for a single segment, extending automatically for any
 * closed days inside [start, baseEnd] and chaining to next open day if extension lands on closed day.
 */
export function computeSegmentEndDate(plan, startIso, config = DEFAULT_GYM_CLOSED_CONFIG, customDurationDays = null) {
  const start = String(startIso).slice(0, 10);
  if (plan === 'sesion') return start;

  if (typeof customDurationDays === 'number' && Number.isFinite(customDurationDays) && customDurationDays > 0) {
    const firstOpen = nextOpenDate(start, config);
    return shiftByOpenDays(firstOpen, Math.max(0, Math.trunc(customDurationDays) - 1), config);
  }

  if (plan === 'semana') {
    const firstOpen = nextOpenDate(start, config);
    return shiftByOpenDays(firstOpen, 6, config);
  }

  const baseEnd = computeCalendarMonthBaseEndDate(start);
  const calendarDays = diffDaysIso(start, baseEnd) + 1;
  let closedCount = 0;
  let cursor = start;
  for (let i = 0; i < calendarDays; i++) {
    if (isGymClosedDate(cursor, config)) closedCount += 1;
    cursor = addDaysIso(cursor, 1);
  }

  if (closedCount === 0) {
    return isGymClosedDate(baseEnd, config) ? nextOpenDate(baseEnd, config) : baseEnd;
  }

  return shiftByOpenDays(baseEnd, closedCount, config);
}

export function recomputeMembershipFromHistory({
  membership,
  serverTodayCaracas,
  config = DEFAULT_GYM_CLOSED_CONFIG,
}) {
  const closedTodayReason = getClosedDayReason(serverTodayCaracas, config);
  const gymClosedToday = closedTodayReason !== null;

  if (!membership) {
    return {
      serverTodayCaracas,
      hasMembership: false,
      plan: null,
      startDate: null,
      endDate: null,
      daysLeft: 0,
      totalOpenDays: 30,
      usesRemaining: 0,
      status: 'sin_plan',
      color: 'gray',
      label: 'Sin membresía activa',
      canRenew: true,
      gymClosedToday,
      closedTodayReason,
      activeAdjustmentsCount: 0,
      netAdjustmentDays: 0,
    };
  }

  const activeActivations = Array.isArray(membership.activations)
    ? membership.activations.filter((a) => !a.revertedAt)
    : [];

  const activeAdjustments = Array.isArray(membership.adjustments)
    ? membership.adjustments.filter((adj) => !adj.undoneAt)
    : [];
  const netAdjustmentDays = activeAdjustments.reduce((acc, a) => acc + Math.trunc(Number(a.deltaDays || 0)), 0);

  if (Array.isArray(membership.activations) && membership.activations.length > 0 && activeActivations.length === 0) {
    return {
      serverTodayCaracas,
      hasMembership: false,
      plan: membership.plan,
      startDate: null,
      endDate: null,
      daysLeft: 0,
      totalOpenDays: membership.plan === 'semana' ? 7 : membership.plan === 'sesion' ? 1 : 30,
      usesRemaining: 0,
      status: 'vencida',
      color: 'gray',
      label: 'Membresía revertida / sin plan',
      canRenew: true,
      gymClosedToday,
      closedTodayReason,
      activeAdjustmentsCount: activeAdjustments.length,
      netAdjustmentDays,
    };
  }

  const latestPlan =
    activeActivations.length > 0 ? activeActivations[activeActivations.length - 1].plan : membership.plan;

  if (latestPlan === 'sesion') {
    const uses = Math.max(0, Number(membership.usesRemaining ?? (membership.status === 'activa' ? 1 : 0)));
    return {
      serverTodayCaracas,
      hasMembership: uses > 0,
      plan: 'sesion',
      startDate: membership.startDate,
      endDate: membership.endDate || membership.startDate,
      daysLeft: uses,
      totalOpenDays: 1,
      usesRemaining: uses,
      status: uses > 0 ? 'activa' : 'usada',
      color: uses > 0 ? 'green' : 'gray',
      label: uses > 0 ? `${uses} sesión disponible` : 'Sesión usada',
      canRenew: true,
      gymClosedToday,
      closedTodayReason,
      activeAdjustmentsCount: activeAdjustments.length,
      netAdjustmentDays,
    };
  }

  let effectiveStart = membership.startDate;
  let computedEnd = membership.endDate || computeSegmentEndDate(latestPlan, membership.startDate, config);

  if (activeActivations.length > 0) {
    let runningStart = null;
    let runningEnd = null;

    for (const act of activeActivations) {
      if (act.plan === 'sesion') continue;
      const segStart =
        runningEnd && runningEnd >= act.activatedOnCaracas
          ? addDaysIso(runningEnd, 1)
          : act.startDate || act.activatedOnCaracas;
      let segEnd = computeSegmentEndDate(act.plan, segStart, config, act.customDurationDays ?? null);
      if (act.preservedFloorEndDate && act.preservedFloorEndDate > segEnd) {
        segEnd = act.preservedFloorEndDate;
      }
      if (!runningStart) runningStart = segStart;
      runningEnd = segEnd;
    }

    if (runningStart && runningEnd) {
      effectiveStart = runningStart;
      computedEnd = runningEnd;
    }
  } else if (membership.startDate) {
    const freshEnd = computeSegmentEndDate(latestPlan, membership.startDate, config);
    const floor = membership.preservedFloorEndDate || membership.endDate || null;
    computedEnd = floor && floor > freshEnd ? floor : freshEnd;
  }

  if (netAdjustmentDays !== 0) {
    computedEnd = shiftByOpenDays(computedEnd, netAdjustmentDays, config);
  }
  if (membership.preservedFloorEndDate && netAdjustmentDays >= 0 && membership.preservedFloorEndDate > computedEnd) {
    computedEnd = membership.preservedFloorEndDate;
  }

  const totalOpenDays = Math.max(1, countOpenDaysInclusive(effectiveStart, computedEnd, config));
  const daysLeft = countOpenDaysInclusive(serverTodayCaracas, computedEnd, config);

  if (daysLeft <= 0 || serverTodayCaracas > computedEnd) {
    return {
      serverTodayCaracas,
      hasMembership: false,
      plan: latestPlan,
      startDate: effectiveStart,
      endDate: computedEnd,
      daysLeft: 0,
      totalOpenDays,
      usesRemaining: 0,
      status: 'vencida',
      color: 'gray',
      label: 'Membresía vencida',
      canRenew: true,
      gymClosedToday,
      closedTodayReason,
      activeAdjustmentsCount: activeAdjustments.length,
      netAdjustmentDays,
    };
  }

  const color = daysLeft > 7 ? 'green' : daysLeft >= 3 ? 'amber' : 'red';

  return {
    serverTodayCaracas,
    hasMembership: true,
    plan: latestPlan,
    startDate: effectiveStart,
    endDate: computedEnd,
    daysLeft,
    totalOpenDays,
    usesRemaining: 0,
    status: 'activa',
    color,
    label: `Te quedan ${daysLeft} de ${totalOpenDays} días`,
    canRenew: daysLeft <= 5,
    gymClosedToday,
    closedTodayReason,
    activeAdjustmentsCount: activeAdjustments.length,
    netAdjustmentDays,
  };
}

export function applyMembershipActivation({
  existing,
  sourceId,
  sourceType,
  plan,
  serverTodayCaracas,
  config = DEFAULT_GYM_CLOSED_CONFIG,
  customDurationDays = null,
  nowIso,
}) {
  const now = nowIso || new Date().toISOString();

  let activations = Array.isArray(existing?.activations) ? [...existing.activations] : [];

  if (activations.length === 0 && existing && existing.startDate && existing.plan !== 'sesion') {
    const legacySnap = recomputeMembershipFromHistory({ membership: existing, serverTodayCaracas, config });
    if (legacySnap.endDate && legacySnap.endDate >= serverTodayCaracas) {
      activations.push({
        id: `LEGACY_${existing.startDate}_${existing.plan}`,
        plan: existing.plan,
        sourceType: 'legacy',
        activatedOnCaracas: existing.startDate,
        startDate: existing.startDate,
        computedEndDate: legacySnap.endDate,
        preservedFloorEndDate: existing.preservedFloorEndDate || existing.endDate || null,
        createdAt: existing.updatedAt || now,
      });
    }
  }

  // Idempotency: 1 activation per payment/contract ID
  if (activations.some((a) => a.id === sourceId && !a.revertedAt)) {
    return {
      membership: existing,
      applied: false,
      snapshot: recomputeMembershipFromHistory({ membership: existing, serverTodayCaracas, config }),
    };
  }

  const adjustments = Array.isArray(existing?.adjustments) ? [...existing.adjustments] : [];

  if (plan === 'sesion') {
    const prevUses = existing?.plan === 'sesion' && existing.status === 'activa' ? Number(existing.usesRemaining || 0) : 0;
    activations.push({
      id: sourceId,
      plan: 'sesion',
      sourceType,
      activatedOnCaracas: serverTodayCaracas,
      startDate: serverTodayCaracas,
      computedEndDate: serverTodayCaracas,
      createdAt: now,
    });
    const nextMem = {
      plan: 'sesion',
      startDate: serverTodayCaracas,
      endDate: serverTodayCaracas,
      totalDays: 1,
      usesRemaining: prevUses + 1,
      status: 'activa',
      activations,
      adjustments,
      updatedAt: now,
    };
    return {
      membership: nextMem,
      applied: true,
      snapshot: recomputeMembershipFromHistory({ membership: nextMem, serverTodayCaracas, config }),
    };
  }

  const currentSnap = existing
    ? recomputeMembershipFromHistory({ membership: existing, serverTodayCaracas, config })
    : null;
  const isEarlyRenewal = Boolean(
    currentSnap &&
      currentSnap.hasMembership &&
      currentSnap.plan !== 'sesion' &&
      currentSnap.endDate &&
      currentSnap.endDate >= serverTodayCaracas
  );

  // Early renewal starts the DAY AFTER current endDate!
  const segStart = isEarlyRenewal ? addDaysIso(currentSnap.endDate, 1) : serverTodayCaracas;
  const segEnd = computeSegmentEndDate(plan, segStart, config, customDurationDays);

  activations.push({
    id: sourceId,
    plan,
    sourceType,
    activatedOnCaracas: serverTodayCaracas,
    startDate: segStart,
    computedEndDate: segEnd,
    ...(typeof customDurationDays === 'number' && customDurationDays > 0 ? { customDurationDays: Math.trunc(customDurationDays) } : {}),
    createdAt: now,
  });

  const draftMem = {
    plan,
    startDate: isEarlyRenewal && existing?.startDate ? existing.startDate : segStart,
    endDate: segEnd,
    preservedFloorEndDate: existing?.preservedFloorEndDate || null,
    usesRemaining: 0,
    status: 'activa',
    activations,
    adjustments,
    updatedAt: now,
  };

  const snap = recomputeMembershipFromHistory({ membership: draftMem, serverTodayCaracas, config });
  draftMem.endDate = snap.endDate || segEnd;
  draftMem.totalDays = snap.totalOpenDays;
  draftMem.status = snap.status === 'activa' ? 'activa' : 'vencida';

  return { membership: draftMem, applied: true, snapshot: snap };
}

export function revertMembershipActivation({
  existing,
  sourceId,
  reason,
  serverTodayCaracas,
  config = DEFAULT_GYM_CLOSED_CONFIG,
  nowIso,
}) {
  const now = nowIso || new Date().toISOString();

  if (!existing || !Array.isArray(existing.activations)) {
    return {
      membership: existing || null,
      reverted: false,
      snapshot: recomputeMembershipFromHistory({ membership: existing, serverTodayCaracas, config }),
    };
  }

  let found = false;
  let revertedPlan = null;
  const nextActivations = existing.activations.map((a) => {
    if (a.id === sourceId && !a.revertedAt) {
      found = true;
      revertedPlan = a.plan;
      return { ...a, revertedAt: now, revertReason: reason };
    }
    return a;
  });

  if (!found) {
    return {
      membership: existing,
      reverted: false,
      snapshot: recomputeMembershipFromHistory({ membership: existing, serverTodayCaracas, config }),
    };
  }

  const nextUses =
    revertedPlan === 'sesion'
      ? Math.max(0, Number(existing.usesRemaining || 0) - 1)
      : existing.usesRemaining ?? 0;

  const draftMem = {
    ...existing,
    usesRemaining: nextUses,
    activations: nextActivations,
    updatedAt: now,
  };

  const snap = recomputeMembershipFromHistory({ membership: draftMem, serverTodayCaracas, config });
  draftMem.endDate = snap.endDate || existing.endDate;
  draftMem.totalDays = snap.totalOpenDays;
  draftMem.status = snap.status === 'activa' ? 'activa' : snap.status === 'usada' ? 'usada' : 'vencida';

  return { membership: draftMem, reverted: true, snapshot: snap };
}

export function isMembershipActiveOnDate({
  membership,
  targetDateIso,
  config = DEFAULT_GYM_CLOSED_CONFIG,
}) {
  if (!membership || membership.plan === 'sesion') return false;
  const snap = recomputeMembershipFromHistory({
    membership,
    serverTodayCaracas: targetDateIso,
    config,
  });
  return Boolean(
    snap.hasMembership &&
      snap.startDate &&
      snap.endDate &&
      snap.startDate <= targetDateIso &&
      snap.endDate >= targetDateIso
  );
}
