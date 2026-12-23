'use strict';

/**
 * MULTI-SUPPLIER RECORDS
 * ---------------------------------------------------------------------------
 * One document per supplier in `suppliers`. Credentials live in the same doc
 * under `credentials` and are never returned by publicView(), so the admin UI
 * only ever sees whether a supplier is configured.
 *
 * Shared by the admin endpoints, the routing/fulfilment code and the CJ
 * client. The legacy single-account setup (settings/cj) is migrated into a
 * real supplier row the first time the list is read.
 */

const COLLECTION = 'suppliers';
const TYPES = ['cj', 'manual'];
const STATUSES = ['active', 'paused', 'disconnected'];

function str(v) { return String(v == null ? '' : v).trim(); }

function cleanList(value, max, norm) {
  const raw = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const s = norm ? norm(str(raw[i])) : str(raw[i]);
    if (s && out.indexOf(s) < 0) out.push(s);
    if (out.length >= (max || 100)) break;
  }
  return out;
}

function numOrNull(v, min, max) {
  if (v === null || v === undefined || v === '') return null;
  let n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (min !== undefined && n < min) n = min;
  if (max !== undefined && n > max) n = max;
  return n;
}

/* Safe shape for the browser - no API key, no token. */
function publicView(doc) {
  const d = doc || {};
  const creds = d.credentials || {};
  return {
    id: str(d.id),
    name: str(d.name) || 'Unnamed supplier',
    type: TYPES.indexOf(str(d.type)) >= 0 ? str(d.type) : 'manual',
    status: STATUSES.indexOf(str(d.status)) >= 0 ? str(d.status) : 'active',
    contactEmail: str(d.contactEmail),
    phone: str(d.phone),
    website: str(d.website),
    country: str(d.country).toUpperCase(),
    notes: str(d.notes),
    leadTimeDays: numOrNull(d.leadTimeDays, 0, 365),
    markup: numOrNull(d.markup, 1, 20) != null ? numOrNull(d.markup, 1, 20) : 2,
    autoFulfill: d.autoFulfill !== false,
    priority: numOrNull(d.priority, 0, 999) != null ? numOrNull(d.priority, 0, 999) : 100,
    categories: cleanList(d.categories),
    productIds: cleanList(d.productIds, 500),
    countries: cleanList(d.countries).map((c) => c.toUpperCase()),
    minOrderValue: numOrNull(d.minOrderValue, 0),
    maxOrderValue: numOrNull(d.maxOrderValue, 0),
    isDefault: !!d.isDefault,
    configured: !!str(creds.apiKey),
    lastTestAt: d.lastTestAt || null,
    lastTestOk: d.lastTestOk === undefined || d.lastTestOk === null ? null : !!d.lastTestOk,
    lastTestError: str(d.lastTestError),
    createdAt: d.createdAt || null,
    updatedAt: d.updatedAt || null,
  };
}

/**
 * Validate/normalise a create (partial=false) or patch (partial=true).
 * Credentials are only touched when apiKey/email are present in the body.
 */
function normalizeInput(body, partial) {
  const b = body || {};
  const out = {};
  const set = (key, fn) => {
    if (partial && b[key] === undefined) return;
    const v = fn(b[key]);
    if (v !== undefined) out[key] = v;
  };

  set('name', (v) => str(v).slice(0, 120));
  set('type', (v) => (str(v).toLowerCase() === 'cj' ? 'cj' : 'manual'));
  set('status', (v) => {
    const s = str(v).toLowerCase();
    return STATUSES.indexOf(s) >= 0 ? s : 'active';
  });
  set('contactEmail', (v) => str(v).slice(0, 200));
  set('phone', (v) => str(v).slice(0, 60));
  set('website', (v) => str(v).slice(0, 300));
  set('country', (v) => str(v).toUpperCase().slice(0, 2));
  set('notes', (v) => str(v).slice(0, 1000));
  set('leadTimeDays', (v) => numOrNull(v, 0, 365));
  set('markup', (v) => numOrNull(v, 1, 20) != null ? numOrNull(v, 1, 20) : 2);
  set('autoFulfill', (v) => v !== false && v !== 'false');
  set('priority', (v) => numOrNull(v, 0, 999) != null ? Math.round(numOrNull(v, 0, 999)) : 100);
  set('categories', (v) => cleanList(v, 100, (x) => x.toLowerCase()));
  set('productIds', (v) => cleanList(v, 500));
  set('countries', (v) => cleanList(v, 100, (x) => x.toUpperCase()));
  set('minOrderValue', (v) => numOrNull(v, 0));
  set('maxOrderValue', (v) => numOrNull(v, 0));
  set('isDefault', (v) => !!v);

  const wantsKey = b.apiKey !== undefined && str(b.apiKey) !== '' && str(b.apiKey) !== '********';
  const wantsEmail = b.email !== undefined;
  if (wantsKey || wantsEmail) {
    out.credentials = {};
    if (wantsKey) {
      out.credentials.apiKey = str(b.apiKey).slice(0, 500);
      /* A new key invalidates the cached token. */
      out.credentials.accessToken = null;
      out.credentials.tokenExpiry = null;
    }
    if (wantsEmail) out.credentials.email = str(b.email).slice(0, 200);
  }
  return out;
}

async function listSuppliers(db) {
  const snap = await db.collection(COLLECTION).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function getSupplier(db, id) {
  const snap = await db.collection(COLLECTION).doc(String(id)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/* Migrate the old single CJ account (settings/cj) into a supplier row once. */
async function ensureLegacySupplier(db) {
  const existing = await db.collection(COLLECTION).limit(1).get();
  if (!existing.empty) return null;
  const legacy = await db.collection('settings').doc('cj').get();
  const d = legacy.exists ? legacy.data() : null;
  if (!d || !d.apiKey) return null;
  const now = new Date().toISOString();
  const ref = db.collection(COLLECTION).doc('cj-default');
  await ref.set({
    name: 'CJ Dropshipping',
    type: 'cj',
    status: 'active',
    isDefault: true,
    priority: 100,
    markup: Number(d.markup) || 2,
    autoFulfill: !!d.autoFulfill,
    categories: [],
    productIds: [],
    countries: [],
    contactEmail: '',
    phone: '',
    website: 'https://www.cjdropshipping.com',
    country: '',
    notes: 'Migrated from the original single CJ account.',
    leadTimeDays: null,
    credentials: {
      apiKey: d.apiKey,
      email: d.email || '',
      accessToken: d.accessToken || null,
      tokenExpiry: d.tokenExpiry || null,
    },
    createdAt: now,
    updatedAt: now,
    migratedFrom: 'settings/cj',
  });
  return { id: ref.id, ...(await ref.get()).data() };
}

/* Exactly one default supplier at a time. */
async function clearOtherDefaults(db, keepId) {
  const snap = await db.collection(COLLECTION).where('isDefault', '==', true).get();
  const batch = db.batch();
  let touched = 0;
  snap.docs.forEach((doc) => {
    if (doc.id === keepId) return;
    batch.set(doc.ref, { isDefault: false, updatedAt: new Date().toISOString() }, { merge: true });
    touched++;
  });
  if (touched) await batch.commit();
}

/* Suppliers that can receive orders right now (routing shape). */
async function activeSuppliers(db) {
  const { supplierView } = require('./supplier-routing');
  const list = await listSuppliers(db);
  return list.filter((s) => s.status === 'active').map((s) => supplierView(s));
}

module.exports = {
  COLLECTION,
  TYPES,
  STATUSES,
  publicView,
  normalizeInput,
  cleanList,
  listSuppliers,
  getSupplier,
  ensureLegacySupplier,
  clearOtherDefaults,
  activeSuppliers,
};
