/**
 * CJ Dropshipping API client.
 * Docs: https://developers.cjdropshipping.com
 *
 * Credentials come from a supplier document (`suppliers/:id.credentials`).
 * When no supplier is passed the legacy single account in `settings/cj` is
 * used, so older endpoints keep working during the migration.
 */
'use strict';

const BASE = 'https://developers.cjdropshipping.com/api2.0/v1';
const SUPPLIERS = 'suppliers';

async function getSettings(db) {
  const snap = await db.collection('settings').doc('cj').get();
  return snap.exists ? snap.data() : null;
}

async function saveSettings(db, data) {
  await db.collection('settings').doc('cj').set({ ...data, updatedAt: new Date().toISOString() }, { merge: true });
}

/* Credentials for a supplier, or the legacy settings/cj account. */
async function credentialsFor(db, supplier) {
  if (supplier && supplier.credentials) {
    return { ...supplier.credentials, _supplierId: supplier.id };
  }
  const legacy = await getSettings(db);
  return legacy ? { ...legacy, _supplierId: null } : null;
}

/* Persist token/api key back where they came from. */
async function saveCredentials(db, supplier, creds, patch) {
  if (supplier && supplier.id) {
    const merged = Object.assign({}, creds, patch);
    delete merged._supplierId;
    await db.collection(SUPPLIERS).doc(supplier.id).set({ credentials: merged, updatedAt: new Date().toISOString() }, { merge: true });
    supplier.credentials = merged;
    return;
  }
  const clean = Object.assign({}, patch);
  await saveSettings(db, clean);
}

async function request(path, { method = 'GET', token, body, query } = {}) {
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '')).toString() : '';
  const res = await fetch(BASE + path + qs, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'CJ-Access-Token': token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || (json && json.result === false)) {
    const msg = (json && (json.message || json.msg)) || `CJ request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return json && json.data !== undefined ? json.data : json;
}

async function getToken(db, supplier) {
  const creds = await credentialsFor(db, supplier);
  /* CJ authenticates with the API key alone (the docs' body is { apiKey }). */
  if (!creds || !creds.apiKey) throw new Error('CJ not configured - add your API key first');
  if (creds.accessToken && creds.tokenExpiry && Date.now() < new Date(creds.tokenExpiry).getTime() - 60000) {
    return creds.accessToken;
  }
  /* CJ's auth endpoint is /authentication/getAccessToken. The old
     /getAccessTokenV2 path answers "Interface not found". */
  const data = await request('/authentication/getAccessToken', {
    method: 'POST',
    body: { apiKey: creds.apiKey },
  });
  const accessToken = data.accessToken;
  if (!accessToken) throw new Error('CJ did not return an access token - check your API key');
  const tokenExpiry = data.accessTokenExpiryDate || new Date(Date.now() + 180 * 86400000).toISOString();
  await saveCredentials(db, supplier, creds, { accessToken, tokenExpiry });
  return accessToken;
}

async function call(db, path, opts = {}, supplier) {
  const token = await getToken(db, supplier);
  try {
    return await request(path, { ...opts, token });
  } catch (err) {
    if (err.message && /token|unauthori[sz]ed|login/i.test(err.message)) {
      try {
        const { recordCjTokenFailure } = require('./health');
        await recordCjTokenFailure(db, err.message);
      } catch (ignored) { /* health must never mask the failure */ }
      const creds = await credentialsFor(db, supplier);
      if (creds) await saveCredentials(db, supplier, creds, { accessToken: null, tokenExpiry: null });
      const fresh = await getToken(db, supplier);
      return request(path, { ...opts, token: fresh });
    }
    throw err;
  }
}

function stripHtml(value) {
  return String(value == null ? '' : value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function searchProducts(db, q, { page = 1, size = 20 } = {}, supplier) {
  /* /product/list is deprecated - listV2 is the current search endpoint.
     Fall back to the old one if a store's account cannot use V2 yet. */
  try {
    const data = await call(db, '/product/listV2', { query: { keyWord: q, page, size } }, supplier);
    const content = (data && data.content) || [];
    const products = [];
    content.forEach((group) => {
      ((group && group.productList) || []).forEach((p) => {
        products.push({
          pid: p.id,
          name: p.nameEn,
          image: p.bigImage,
          price: parseFloat(p.sellPrice) || 0,
          category: p.threeCategoryName || '',
          vid: null,
          inventory: p.warehouseInventoryNum != null ? Number(p.warehouseInventoryNum) : null,
        });
      });
    });
    return { total: data && data.totalRecords, products };
  } catch (err) {
    console.warn('[cj] listV2 search failed, falling back to /product/list:', err.message);
    const data = await call(db, '/product/list', { query: { productNameEn: q, pageNum: page, pageSize: size } }, supplier);
    const list = (data && data.list) || [];
    return {
      total: data && data.total,
      products: list.map((p) => ({
        pid: p.pid,
        name: p.productNameEn,
        image: p.productImage,
        price: parseFloat(p.sellPrice) || 0,
        category: p.categoryName,
        vid: (p.productSkuList && p.productSkuList[0] && p.productSkuList[0].vid) || p.vid || null,
        inventory: null,
      })),
    };
  }
}

/* Full product detail: gallery, description, variants (with vids) and real
   inventory. The search row alone has none of that, so importing from it
   produced products that could never be fulfilled. */
async function getProductDetail(db, pid, supplier) {
  const data = await call(db, '/product/query', { query: { pid } }, supplier);
  const variants = Array.isArray(data.variants) ? data.variants : [];
  let inventory = 0;
  let inventoryKnown = false;
  variants.forEach((v) => {
    ((v && v.inventories) || []).forEach((inv) => {
      const n = Number(inv && inv.totalInventory);
      if (Number.isFinite(n)) { inventory += n; inventoryKnown = true; }
    });
  });
  const images = Array.isArray(data.productImageSet) ? data.productImageSet.filter(Boolean) : [];
  if (data.bigImage && images.indexOf(data.bigImage) < 0) images.unshift(data.bigImage);
  return {
    pid: data.pid || pid,
    name: data.productNameEn || '',
    description: stripHtml(data.description || ''),
    category: String(data.categoryName || '').split('/').pop().trim(),
    images,
    image: images[0] || '',
    weight: Number(data.productWeight) || null,
    inventory: inventoryKnown ? inventory : null,
    variants: variants.map((v) => ({
      vid: v.vid || null,
      name: v.variantNameEn || v.variantName || '',
      sku: v.variantSku || '',
      price: Number(v.variantSellPrice) || null,
    })).filter((v) => v.vid),
  };
}

async function createOrder(db, order, lineItems, supplier) {
  const addr = order.shippingAddress || {};
  const body = {
    orderNumber: String(order.orderNumber || order.id),
    platform: 'Api',
    payType: 3,
    shippingCountryCode: (addr.country || '').slice(0, 2).toUpperCase() || 'US',
    shippingCountry: addr.country || '',
    shippingProvince: addr.state || '',
    shippingCity: addr.city || '',
    shippingZip: addr.zipCode || addr.postalCode || '',
    shippingAddress: addr.street || '',
    shippingCustomerName: addr.fullName || '',
    shippingPhone: addr.phone || '',
    products: lineItems.map((it) => ({ vid: it.vid, quantity: it.quantity })),
  };
  return call(db, '/shopping/order/createOrderV2', { method: 'POST', body }, supplier);
}

async function getOrderDetail(db, cjOrderId, supplier) {
  return call(db, '/shopping/order/getOrderDetail', { query: { orderId: cjOrderId } }, supplier);
}

async function getTrackInfo(db, logisticName, trackNumber, supplier) {
  return call(db, '/logistic/getTrackInfo', { query: { logisticName, trackNumber } }, supplier);
}

module.exports = {
  getSettings, saveSettings, getToken, credentialsFor, saveCredentials,
  searchProducts, getProductDetail, createOrder, getOrderDetail, getTrackInfo,
};
