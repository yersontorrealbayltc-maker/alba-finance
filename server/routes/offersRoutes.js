import { formatCaracasTodayIso } from '../../shared/albaCredit/membershipEngineCore.js';

export const OFFER_REGULAR_PRICES_CENTS = { sesion: 150, semana: 500, mensualidad: 1800 };

export function computeOfferStatus(offer, serverTodayCaracas) {
  if (!offer) return 'vencida';
  if (offer.paused) return 'pausada';
  const start = String(offer.startDate || '').slice(0, 10);
  const end = String(offer.endDate || '').slice(0, 10);
  if (start && serverTodayCaracas < start) return 'programada';
  if (end && serverTodayCaracas > end) return 'vencida';
  return 'activa';
}

export function validateSpecialOfferForCustomer({ offer, usageDoc, customerId, tierId, serverTodayCaracas }) {
  if (!offer) {
    throw new Error('La oferta seleccionada no existe.');
  }
  if (offer.paused) {
    throw new Error('Esta oferta está pausada actualmente.');
  }
  const start = String(offer.startDate || '').slice(0, 10);
  const end = String(offer.endDate || '').slice(0, 10);
  if (start && serverTodayCaracas < start) {
    throw new Error(`Esta oferta aún no inicia (comienza el ${start}).`);
  }
  if (end && serverTodayCaracas > end) {
    throw new Error(`Esta oferta ya venció (válida hasta el ${end}).`);
  }
  const audience = offer.audienceType || 'all';
  if (audience === 'tier') {
    if (String(offer.targetTierId || '') !== String(tierId || 'bronce')) {
      throw new Error('Esta oferta es exclusiva para otro nivel de cliente.');
    }
  } else if (audience === 'clients') {
    const allowed = Array.isArray(offer.targetClientIds) ? offer.targetClientIds : [];
    if (!allowed.includes(customerId)) {
      throw new Error('Esta oferta especial no está asignada a tu cuenta.');
    }
  }
  const maxUses = Math.max(1, Math.trunc(Number(offer.maxUsesPerClient || 1)));
  const used = Math.max(0, Math.trunc(Number(usageDoc?.usedCount || 0)));
  const reserved = Math.max(0, Math.trunc(Number(usageDoc?.reservedCount || 0)));
  if (used + reserved >= maxUses) {
    throw new Error('Ya alcanzaste el máximo de usos permitidos para esta oferta.');
  }
  return { maxUses, used, reserved, remainingUses: maxUses - (used + reserved) };
}

export function sanitizeOfferPayload(body, actorUid, now) {
  const name = String(body?.name || '').trim();
  if (name.length < 2 || name.length > 100) {
    throw new Error('El nombre de la oferta es obligatorio (2 a 100 caracteres).');
  }
  const serviceModality = String(body?.serviceModality || 'mensualidad').trim();
  if (!Object.prototype.hasOwnProperty.call(OFFER_REGULAR_PRICES_CENTS, serviceModality)) {
    throw new Error('Servicio inválido (use mensualidad, semana o sesion).');
  }
  const regularPriceUsdCents = OFFER_REGULAR_PRICES_CENTS[serviceModality];
  const specialPriceUsdCents = Math.round(Number(body?.specialPriceUsdCents || 0));
  if (!Number.isFinite(specialPriceUsdCents) || specialPriceUsdCents <= 0 || specialPriceUsdCents >= 500000) {
    throw new Error('Precio especial en USD inválido.');
  }
  const defaultDays = serviceModality === 'mensualidad' ? 30 : serviceModality === 'semana' ? 7 : 1;
  const durationDays = Math.max(1, Math.min(365, Math.trunc(Number(body?.durationDays || defaultDays))));
  const startDate = String(body?.startDate || '').trim().slice(0, 10);
  const endDate = String(body?.endDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate) {
    throw new Error('Fechas de inicio y fin inválidas (YYYY-MM-DD, fin >= inicio).');
  }
  const audienceType = ['all', 'tier', 'clients'].includes(String(body?.audienceType || 'all'))
    ? String(body?.audienceType || 'all')
    : 'all';
  const targetTierId =
    audienceType === 'tier' && ['bronce', 'plata', 'oro', 'platino'].includes(String(body?.targetTierId || ''))
      ? String(body.targetTierId)
      : null;
  if (audienceType === 'tier' && !targetTierId) {
    throw new Error('Selecciona el nivel destinatario de la oferta.');
  }
  const targetClientIds =
    audienceType === 'clients'
      ? Array.from(
          new Set((Array.isArray(body?.targetClientIds) ? body.targetClientIds : []).map((s) => String(s).trim()).filter(Boolean))
        )
      : [];
  if (audienceType === 'clients' && targetClientIds.length === 0) {
    throw new Error('Selecciona al menos un cliente para esta oferta.');
  }
  const maxUsesPerClient = Math.max(1, Math.min(50, Math.trunc(Number(body?.maxUsesPerClient || 1))));
  const note = String(body?.note || '').trim().slice(0, 300);

  return {
    name,
    serviceModality,
    regularPriceUsdCents,
    specialPriceUsdCents,
    durationDays,
    startDate,
    endDate,
    audienceType,
    targetTierId,
    targetClientIds,
    maxUsesPerClient,
    note,
    updatedBy: actorUid,
    updatedAt: now,
  };
}

export function mountOffersRoutes(router, { resolveServices, getNowMs }) {
  // Client or Staff/Owner: list currently active & eligible offers for a customer
  router.get('/offers/available', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const targetUid =
        (req.albaAuth.role === 'owner' || req.albaAuth.role === 'staff') && req.query.customerId
          ? String(req.query.customerId).trim()
          : req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());

      const [offersSnap, profSnap, usagesSnap] = await Promise.all([
        adminDb.collection('special_offers').get(),
        adminDb.collection('credit_profiles').doc(targetUid).get(),
        adminDb.collection('offer_usages').where('customerId', '==', targetUid).get(),
      ]);

      const tierId = profSnap.exists ? profSnap.data()?.tierId || 'bronce' : 'bronce';
      const usageByOfferId = new Map(usagesSnap.docs.map((d) => [d.data()?.offerId, d.data()]));

      const available = [];
      for (const d of offersSnap.docs) {
        const offer = { id: d.id, ...d.data() };
        const usageDoc = usageByOfferId.get(offer.id) || { usedCount: 0, reservedCount: 0 };
        try {
          const { remainingUses } = validateSpecialOfferForCustomer({
            offer,
            usageDoc,
            customerId: targetUid,
            tierId,
            serverTodayCaracas,
          });
          available.push({
            id: offer.id,
            name: offer.name,
            serviceModality: offer.serviceModality,
            regularPriceUsdCents: offer.regularPriceUsdCents || OFFER_REGULAR_PRICES_CENTS[offer.serviceModality] || 1800,
            specialPriceUsdCents: offer.specialPriceUsdCents,
            savingsUsdCents: Math.max(0, (offer.regularPriceUsdCents || 0) - offer.specialPriceUsdCents),
            durationDays: offer.durationDays,
            startDate: offer.startDate,
            endDate: offer.endDate,
            note: offer.note || '',
            remainingUses,
            maxUsesPerClient: offer.maxUsesPerClient || 1,
          });
        } catch {
          // Not eligible or expired/exhausted -> do not expose
        }
      }

      available.sort((a, b) => a.endDate.localeCompare(b.endDate) || a.specialPriceUsdCents - b.specialPriceUsdCents);
      res.json({ serverTodayCaracas, items: available });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando ofertas.' });
    }
  });

  // Owner: list all offers with status (activa | programada | vencida | pausada) and usage count
  router.get('/offers/admin', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede administrar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const snap = await adminDb.collection('special_offers').get();
      const items = snap.docs
        .map((d) => {
          const o = { id: d.id, ...d.data() };
          return {
            ...o,
            computedStatus: computeOfferStatus(o, serverTodayCaracas),
            totalUsesCount: Math.max(0, Number(o.totalUsesCount || 0)),
          };
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ serverTodayCaracas, items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error listando ofertas.' });
    }
  });

  // Owner: create new offer
  router.post('/offers', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede crear ofertas especiales.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const now = new Date().toISOString();
      const clean = sanitizeOfferPayload(req.body, req.albaAuth.uid, now);
      const offerId = `OFR_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const docData = {
        id: offerId,
        ...clean,
        paused: false,
        totalUsesCount: 0,
        createdBy: req.albaAuth.uid,
        createdAt: now,
      };
      await adminDb.collection('special_offers').doc(offerId).set(docData);
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'CREATE_SPECIAL_OFFER',
        targetId: offerId,
        details: `Oferta "${clean.name}" ($${(clean.specialPriceUsdCents / 100).toFixed(2)}, ${clean.durationDays}d, ${clean.startDate}..${clean.endDate})`,
        createdAt: now,
      });
      res.status(201).json(docData);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error creando oferta.' });
    }
  });

  // Owner: edit offer
  router.put('/offers/:offerId', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const ref = adminDb.collection('special_offers').doc(offerId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const now = new Date().toISOString();
      const clean = sanitizeOfferPayload(req.body, req.albaAuth.uid, now);
      const updated = { ...snap.data(), ...clean, id: offerId };
      await ref.set(updated);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error editando oferta.' });
    }
  });

  // Owner: pause/resume offer
  router.post('/offers/:offerId/toggle-pause', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede pausar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const ref = adminDb.collection('special_offers').doc(offerId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const prev = snap.data();
      const nextPaused = !prev.paused;
      const now = new Date().toISOString();
      await ref.update({ paused: nextPaused, updatedBy: req.albaAuth.uid, updatedAt: now });
      res.json({ id: offerId, paused: nextPaused });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error actualizando estado.' });
    }
  });

  // Owner: duplicate offer
  router.post('/offers/:offerId/duplicate', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede duplicar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const snap = await adminDb.collection('special_offers').doc(offerId).get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const prev = snap.data();
      const now = new Date().toISOString();
      const newId = `OFR_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const copy = {
        ...prev,
        id: newId,
        name: `${prev.name} (Copia)`.slice(0, 100),
        paused: false,
        totalUsesCount: 0,
        createdBy: req.albaAuth.uid,
        createdAt: now,
        updatedBy: req.albaAuth.uid,
        updatedAt: now,
      };
      await adminDb.collection('special_offers').doc(newId).set(copy);
      res.status(201).json(copy);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error duplicando oferta.' });
    }
  });
}
