/**
 * Motor Inteligente de Calendario de Pagos (Alba Finance)
 *
 * Reglas deterministas:
 * 1. Anclaje a la fecha de solicitud (el usuario NO puede editar fechas).
 * 2. Perfiles de solicitud:
 *    - principios (días 1-10): 1c -> día 15; 2c -> 15 y fin de mes; 3c -> 15, fin de mes y día ~solicitud (<15) del mes siguiente.
 *    - mitad (días 11-20): 1c -> fin de mes; 2c -> fin de mes y principios del mes siguiente (día 10); 3c -> fin de mes, principios del mes siguiente (día 7) y día ~solicitud del mes siguiente.
 *    - finales (días 21-31): 1c -> principios del mes siguiente; 2c -> principios y mitad (día 15) del mes siguiente; 3c -> principios, mitad (día 15) y día ~solicitud del mes siguiente.
 * 3. Últimos días del mes (últimos 3 días, ej. 28-31): todas las cuotas pasan al mes siguiente calculando cada 15 días desde la solicitud.
 * 4. Día no hábil (sábado/domingo): se adelanta automáticamente al viernes anterior.
 * 5. Hábitos de cobro del gimnasio: semanal (vie-sáb-dom) y quincenal (15 y 30-31). Registra advertencia informativa sin bloquear.
 * 6. Recargo simple sobre el principal (sin interés compuesto).
 */

export type PerfilSolicitud = 'principios' | 'mitad' | 'finales';

export interface CalendarioPagosParams {
  fechaSolicitud: Date;
  cuotas: 1 | 2 | 3;
  montoPrincipal: number;
  recargoPorcentaje: number; // e.g. 0.10, 0.18, 0.26 (or percentage > 1 normalized)
}

export interface CalendarioPagosResult {
  fechasPago: Date[];
  fechasPagoIso: string[];
  ajustesDiaHabil: boolean[];
  perfilSolicitud: PerfilSolicitud;
  montoTotal: number;
  montoCuota: number;
  recargoAplicado: number;
  advertencias: string[];
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

function makeUtcDate(year: number, monthIndex0: number, day: number): Date {
  const maxDay = daysInUtcMonth(year, monthIndex0);
  const clamped = Math.max(1, Math.min(maxDay, day));
  return new Date(Date.UTC(year, monthIndex0, clamped, 12, 0, 0));
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days, 12, 0, 0)
  );
}

export function formatUtcIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIsoToUtcNoon(isoDate: string): Date {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

export function obtenerPerfilSolicitud(fechaSolicitud: Date): PerfilSolicitud {
  const day = fechaSolicitud.getUTCDate();
  if (day <= 10) return 'principios';
  if (day <= 20) return 'mitad';
  return 'finales';
}

/**
 * Regla 4: Si una fecha cae sábado (6) o domingo (0), se adelanta al viernes anterior.
 */
export function ajustarADiaHabil(fecha: Date): Date {
  const dow = fecha.getUTCDay();
  if (dow === 6) return addUtcDays(fecha, -1); // Sábado -> Viernes
  if (dow === 0) return addUtcDays(fecha, -2); // Domingo -> Viernes
  return new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate(), 12, 0, 0));
}

function esDiaHabitoCobroGimnasio(fecha: Date): boolean {
  const dow = fecha.getUTCDay();
  const day = fecha.getUTCDate();
  const lastDay = daysInUtcMonth(fecha.getUTCFullYear(), fecha.getUTCMonth());
  // Viernes (5), sábado (6), domingo (0), día 15, o fin de mes (30/31 o último día de feb)
  return dow === 5 || dow === 6 || dow === 0 || day === 15 || day >= 30 || day === lastDay;
}

export function calcularCalendarioPagos(params: CalendarioPagosParams): CalendarioPagosResult {
  const { fechaSolicitud, cuotas, montoPrincipal } = params;
  const rawRate = params.recargoPorcentaje;
  const recargoAplicado = rawRate > 1 ? rawRate / 100 : Math.max(0, rawRate);

  const y = fechaSolicitud.getUTCFullYear();
  const m = fechaSolicitud.getUTCMonth(); // 0-based
  const d = fechaSolicitud.getUTCDate();
  const lastDayCur = daysInUtcMonth(y, m);
  const perfilSolicitud = obtenerPerfilSolicitud(fechaSolicitud);
  const advertencias: string[] = [];

  // Regla 3: últimos días del mes (últimos 3 días, ej. 28-31 en mes de 31 días)
  const esUltimosDiasMes = d >= lastDayCur - 3;

  let baseDates: Date[] = [];

  if (esUltimosDiasMes) {
    advertencias.push(
      'Solicitud en los últimos días del mes: las cuotas pasan al mes siguiente con cálculo cada 15 días desde la solicitud.'
    );
    const baseAnchor = makeUtcDate(y, m, d);
    const c1 = addUtcDays(baseAnchor, 15);
    if (cuotas === 1) {
      baseDates = [c1];
    } else if (cuotas === 2) {
      baseDates = [c1, addUtcDays(baseAnchor, 30)];
    } else {
      // 3ª cuota anclada cerca del día de solicitud en el mes siguiente a la 2ª cuota
      const c2 = addUtcDays(baseAnchor, 30);
      const c3Raw = addUtcDays(baseAnchor, 45);
      const c3 =
        c3Raw.getUTCFullYear() === c2.getUTCFullYear() && c3Raw.getUTCMonth() === c2.getUTCMonth()
          ? makeUtcDate(c2.getUTCFullYear(), c2.getUTCMonth() + 1, Math.min(d, 28))
          : c3Raw;
      baseDates = [c1, c2, c3];
    }
  } else if (perfilSolicitud === 'principios') {
    // Días 1-10
    const d15 = makeUtcDate(y, m, 15);
    const dFinMes = makeUtcDate(y, m, lastDayCur);
    if (cuotas === 1) {
      baseDates = [d15];
    } else if (cuotas === 2) {
      baseDates = [d15, dFinMes];
    } else {
      // 3ª cuota antes del 15 del mes siguiente, anclada al día de solicitud
      const anchorDay = Math.max(1, Math.min(14, d));
      const d3 = makeUtcDate(y, m + 1, anchorDay);
      baseDates = [d15, dFinMes, d3];
    }
  } else if (perfilSolicitud === 'mitad') {
    // Días 11-20
    const dFinMes = makeUtcDate(y, m, lastDayCur);
    if (cuotas === 1) {
      baseDates = [dFinMes];
    } else if (cuotas === 2) {
      // Último día del mes + principios del mes siguiente (día 10, no muy cerca del 30/31)
      baseDates = [dFinMes, makeUtcDate(y, m + 1, 10)];
    } else {
      // Último día del mes + principios del mes siguiente (día 7) + anclada a la fecha de solicitud en el mes siguiente
      const d2 = makeUtcDate(y, m + 1, 7);
      const anchorDay = Math.max(14, Math.min(20, d));
      const d3 = makeUtcDate(y, m + 1, anchorDay);
      baseDates = [dFinMes, d2, d3];
    }
  } else {
    // Finales (días 21 hasta antes de los últimos 3 días)
    const dPrincipiosNext = makeUtcDate(y, m + 1, 7);
    const dMitadNext = makeUtcDate(y, m + 1, 15);
    if (cuotas === 1) {
      baseDates = [dPrincipiosNext];
    } else if (cuotas === 2) {
      baseDates = [dPrincipiosNext, dMitadNext];
    } else {
      // Principios + mitad + anclada al día de solicitud en el mes siguiente
      const d3 = makeUtcDate(y, m + 1, Math.max(21, d));
      baseDates = [dPrincipiosNext, dMitadNext, d3];
    }
  }

  // Regla 4: Ajustar cada fecha a día hábil (sábado/domingo -> viernes anterior)
  const fechasPago: Date[] = [];
  const ajustesDiaHabil: boolean[] = [];

  for (let i = 0; i < baseDates.length; i += 1) {
    const raw = baseDates[i];
    const adjusted = ajustarADiaHabil(raw);
    const wasAdjusted = formatUtcIsoDate(raw) !== formatUtcIsoDate(adjusted);
    fechasPago.push(adjusted);
    ajustesDiaHabil.push(wasAdjusted);
    if (wasAdjusted) {
      advertencias.push(
        `Cuota ${i + 1} movida al viernes ${formatUtcIsoDate(adjusted)} por caer en fin de semana.`
      );
    }
    if (!esDiaHabitoCobroGimnasio(adjusted)) {
      advertencias.push(
        `Cuota ${i + 1} (${formatUtcIsoDate(adjusted)}) prioriza el anclaje de solicitud sobre días quincenales.`
      );
    }
  }

  const montoTotal = Math.round(montoPrincipal * (1 + recargoAplicado) * 100) / 100;
  const montoCuota = Math.round((montoTotal / cuotas) * 100) / 100;

  return {
    fechasPago,
    fechasPagoIso: fechasPago.map(formatUtcIsoDate),
    ajustesDiaHabil,
    perfilSolicitud,
    montoTotal,
    montoCuota,
    recargoAplicado,
    advertencias,
  };
}
