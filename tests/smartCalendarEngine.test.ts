import { describe, expect, it } from 'vitest';
import {
  ajustarADiaHabil,
  calcularCalendarioPagos,
  formatUtcIsoDate,
  obtenerPerfilSolicitud,
  parseIsoToUtcNoon,
} from '../shared/albaCredit/smartCalendarEngine';
import { computeInstallmentLateFeeCents } from '../shared/albaCredit/installmentEngine';

describe('Motor Inteligente de Calendario de Pagos (smartCalendarEngine)', () => {
  it('1. Solicitud día 5 (principios de mes): 1, 2 y 3 cuotas ancladas al día 5 del mes siguiente', () => {
    const fecha = parseIsoToUtcNoon('2027-01-05'); // Martes 5 de enero 2027
    expect(obtenerPerfilSolicitud(fecha)).toBe('principios');

    // 1 cuota -> 15 de enero 2027 (Viernes)
    const p1 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 1,
      montoPrincipal: 1000,
      recargoPorcentaje: 0.1,
    });
    expect(p1.perfilSolicitud).toBe('principios');
    expect(p1.fechasPagoIso).toEqual(['2027-01-15']);
    expect(p1.montoTotal).toBe(1100);
    expect(p1.montoCuota).toBe(1100);

    // 2 cuotas -> 15 de enero (Vie) y 31 de enero (Dom -> ajustado a Viernes 29 de enero!)
    const p2 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 2,
      montoPrincipal: 1000,
      recargoPorcentaje: 0.18,
    });
    expect(p2.fechasPagoIso).toEqual(['2027-01-15', '2027-01-29']);
    expect(p2.ajustesDiaHabil).toEqual([false, true]);
    expect(p2.montoTotal).toBe(1180);
    expect(p2.montoCuota).toBe(590);

    // 3 cuotas -> 15 ene, 29 ene (vie), y 3ª anclada al 5 de febrero (Vie, antes del 15 del mes siguiente)
    const p3 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 3,
      montoPrincipal: 1000,
      recargoPorcentaje: 0.26,
    });
    expect(p3.fechasPagoIso).toEqual(['2027-01-15', '2027-01-29', '2027-02-05']);
    expect(p3.fechasPago[2].getUTCMonth()).toBe(1); // Febrero
    expect(p3.fechasPago[2].getUTCDate()).toBe(5); // Anclada exactamente al día 5
    expect(p3.montoTotal).toBe(1260);
    expect(p3.montoCuota).toBe(420);
  });

  it('2. Solicitud día 15 (mitad de mes): 1, 2 y 3 cuotas', () => {
    const fecha = parseIsoToUtcNoon('2027-01-15');
    expect(obtenerPerfilSolicitud(fecha)).toBe('mitad');

    // 1 cuota -> último día del mes (31 ene es Dom -> Viernes 29 ene)
    const p1 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 1,
      montoPrincipal: 100,
      recargoPorcentaje: 0.1,
    });
    expect(p1.fechasPagoIso).toEqual(['2027-01-29']);

    // 2 cuotas -> fin de mes (29 ene) y principios del mes siguiente (10 feb, Mié)
    const p2 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 2,
      montoPrincipal: 100,
      recargoPorcentaje: 0.18,
    });
    expect(p2.fechasPagoIso).toEqual(['2027-01-29', '2027-02-10']);

    // 3 cuotas -> fin de mes (29 ene), principios (7 feb Dom -> Vie 5 feb), y 3ª anclada al 15 feb (Lun)
    const p3 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 3,
      montoPrincipal: 100,
      recargoPorcentaje: 0.26,
    });
    expect(p3.fechasPagoIso).toEqual(['2027-01-29', '2027-02-05', '2027-02-15']);
    expect(p3.fechasPago[2].getUTCDate()).toBe(15);
  });

  it('3. Solicitud día 28 (últimos días del mes): desplaza cuotas al mes siguiente cada 15 días', () => {
    const fecha = parseIsoToUtcNoon('2027-01-28'); // Jueves 28 ene 2027
    expect(obtenerPerfilSolicitud(fecha)).toBe('finales');

    const p1 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 1,
      montoPrincipal: 100,
      recargoPorcentaje: 0.1,
    });
    // 28 ene + 15 días = 12 feb 2027 (Viernes) — ya está en el mes siguiente!
    expect(p1.fechasPagoIso).toEqual(['2027-02-12']);
    expect(p1.advertencias.some((a) => a.includes('últimos días del mes'))).toBe(true);

    const p2 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 2,
      montoPrincipal: 100,
      recargoPorcentaje: 0.18,
    });
    // 12 feb (Vie) y 27 feb (Sáb -> ajustado a Viernes 26 feb)
    expect(p2.fechasPagoIso).toEqual(['2027-02-12', '2027-02-26']);

    const p3 = calcularCalendarioPagos({
      fechaSolicitud: fecha,
      cuotas: 3,
      montoPrincipal: 100,
      recargoPorcentaje: 0.26,
    });
    // 12 feb, 26 feb (vie), y 14 mar (Dom -> ajustado a Viernes 12 mar)
    expect(p3.fechasPagoIso).toEqual(['2027-02-12', '2027-02-26', '2027-03-12']);
    expect(p3.fechasPago.every((dt) => dt.getUTCDay() !== 0 && dt.getUTCDay() !== 6)).toBe(true);
  });

  it('4. ajustarADiaHabil: sábado y domingo se adelantan automáticamente al viernes anterior', () => {
    const sabado = parseIsoToUtcNoon('2027-01-09'); // Sábado
    const domingo = parseIsoToUtcNoon('2027-01-10'); // Domingo
    const lunes = parseIsoToUtcNoon('2027-01-11'); // Lunes

    expect(formatUtcIsoDate(ajustarADiaHabil(sabado))).toBe('2027-01-08'); // Viernes
    expect(formatUtcIsoDate(ajustarADiaHabil(domingo))).toBe('2027-01-08'); // Viernes
    expect(formatUtcIsoDate(ajustarADiaHabil(lunes))).toBe('2027-01-11'); // Sin cambio
  });

  it('5. Determinismo y mora cada 15 días contada desde la fecha_pago ajustada a día hábil', () => {
    const fecha = parseIsoToUtcNoon('2027-01-05');
    const a = calcularCalendarioPagos({ fechaSolicitud: fecha, cuotas: 3, montoPrincipal: 18, recargoPorcentaje: 0.26 });
    const b = calcularCalendarioPagos({ fechaSolicitud: fecha, cuotas: 3, montoPrincipal: 18, recargoPorcentaje: 0.26 });
    expect(a.fechasPagoIso).toEqual(b.fechasPagoIso);
    expect(a.montoTotal).toBe(b.montoTotal);

    // Cuota 2 ajustada al viernes 2027-01-29: el mismo viernes mora = 0; 3 días después (2027-02-01) = 1 período (0.75%)
    const sameDay = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 756,
      dueDateIso: a.fechasPagoIso[1],
      todayIso: '2027-01-29',
      lateFeeRatePer15DaysBps: 75,
    });
    expect(sameDay.lateFeeCents).toBe(0);

    const late3Days = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 756,
      dueDateIso: a.fechasPagoIso[1],
      todayIso: '2027-02-01',
      lateFeeRatePer15DaysBps: 75,
    });
    expect(late3Days.periods).toBe(1);
    expect(late3Days.lateFeeCents).toBe(6); // Math.floor((756 * 75 + 5000) / 10000) = 6 cents
  });
});
