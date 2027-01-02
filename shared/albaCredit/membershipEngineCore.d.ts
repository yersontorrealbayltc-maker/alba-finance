import type { ServiceModality } from './types';

export interface GymClosedCalendarConfig {
  extraClosedDates: string[];
  removedDefaultClosedDates: string[];
  weeklyClosedDays: number[];
}

export interface MembershipActivationRecord {
  id: string;
  plan: ServiceModality;
  sourceType: 'contado_app' | 'contado_caja' | 'inicial_credito' | 'contrato_caja' | 'legacy';
  activatedOnCaracas: string;
  startDate: string;
  computedEndDate: string;
  customDurationDays?: number | null;
  preservedFloorEndDate?: string | null;
  revertedAt?: string | null;
  revertReason?: string | null;
  createdAt: string;
}

export interface MembershipAdjustmentRecord {
  id: string;
  kind: 'gym_closure' | 'manual_owner';
  deltaDays: number;
  referenceDate: string;
  reason: string;
  actorUid: string;
  actorEmail: string;
  createdAt: string;
  undoneAt?: string | null;
  undoneBy?: string | null;
}

export interface StoredMembershipData {
  plan: ServiceModality;
  startDate: string;
  endDate?: string;
  preservedFloorEndDate?: string | null;
  totalDays?: number;
  usesRemaining?: number;
  status: 'activa' | 'vencida' | 'usada';
  activations?: MembershipActivationRecord[];
  adjustments?: MembershipAdjustmentRecord[];
  updatedAt: string;
}

export interface ComputedMembershipSnapshot {
  serverTodayCaracas: string;
  hasMembership: boolean;
  plan: ServiceModality | null;
  startDate: string | null;
  endDate: string | null;
  daysLeft: number;
  totalOpenDays: number;
  usesRemaining: number;
  status: 'activa' | 'vencida' | 'usada' | 'sin_plan';
  color: 'green' | 'amber' | 'red' | 'gray';
  label: string;
  canRenew: boolean;
  gymClosedToday: boolean;
  closedTodayReason: string | null;
  activeAdjustmentsCount: number;
  netAdjustmentDays: number;
}

export declare const DEFAULT_GYM_CLOSED_CONFIG: GymClosedCalendarConfig;
export declare function formatCaracasTodayIso(nowMs?: number): string;
export declare function parseIsoParts(iso: string): { year: number; month: number; day: number };
export declare function toIsoDate(year: number, month: number, day: number): string;
export declare function addDaysIso(isoDate: string, days: number): string;
export declare function diffDaysIso(fromIso: string, toIso: string): number;
export declare function getDayOfWeekUtc(isoDate: string): number;
export declare function daysInMonth(year: number, month1Based: number): number;
export declare function computeEasterSundayIso(year: number): string;
export declare function getCarnivalDatesForYear(year: number): { monday: string; tuesday: string };
export declare function getDefaultClosedDatesForYear(year: number): Record<string, string>;
export declare function getClosedDayReason(isoDate: string, config?: GymClosedCalendarConfig): string | null;
export declare function isGymClosedDate(isoDate: string, config?: GymClosedCalendarConfig): boolean;
export declare function nextOpenDate(isoDate: string, config?: GymClosedCalendarConfig): string;
export declare function shiftByOpenDays(fromIso: string, deltaOpenDays: number, config?: GymClosedCalendarConfig): string;
export declare function countOpenDaysInclusive(startIso: string, endIso: string, config?: GymClosedCalendarConfig): number;
export declare function computeCalendarMonthBaseEndDate(startIso: string): string;
export declare function computeSegmentEndDate(plan: ServiceModality, startIso: string, config?: GymClosedCalendarConfig): string;
export declare function recomputeMembershipFromHistory(params: {
  membership: StoredMembershipData | null | undefined;
  serverTodayCaracas: string;
  config?: GymClosedCalendarConfig;
}): ComputedMembershipSnapshot;
export declare function applyMembershipActivation(params: {
  existing: StoredMembershipData | null | undefined;
  sourceId: string;
  sourceType: MembershipActivationRecord['sourceType'];
  plan: ServiceModality;
  serverTodayCaracas: string;
  config?: GymClosedCalendarConfig;
  nowIso?: string;
}): { membership: StoredMembershipData; applied: boolean; snapshot: ComputedMembershipSnapshot };
export declare function revertMembershipActivation(params: {
  existing: StoredMembershipData | null | undefined;
  sourceId: string;
  reason: string;
  serverTodayCaracas: string;
  config?: GymClosedCalendarConfig;
  nowIso?: string;
}): { membership: StoredMembershipData | null; reverted: boolean; snapshot: ComputedMembershipSnapshot };
export declare function isMembershipActiveOnDate(params: {
  membership: StoredMembershipData | null | undefined;
  targetDateIso: string;
  config?: GymClosedCalendarConfig;
}): boolean;
