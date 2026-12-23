const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { getSupplier } = require('../_lib/suppliers');
const cj = require('../_lib/cj');

/* A supplier id is optional: without one the legacy CJ account is used. */
async function supplierFrom(db, id) {
  const key = String(id || '').trim();
  if (!key) return null;
  const supplier = await getSupplier(db, key);
  if (!supplier) {
    const err = new Error('Supplier not found');
    err.status = 404;
    throw err;
  }
  if (supplier.type !== 'cj') {
    const err = new Error('This supplier is not connected to CJ - only CJ suppliers can be searched');
    err.status = 400;
    throw err;
  }
  return supplier;
}

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    const { db } = initFirebase();

    /* GET /admin/supplier-products?q=...&supplierId=... -> CJ search */
    if (req.method === 'GET') {
      const q = String(req.query.q || '').trim();
      if (!q) return res.status(400).json({ error: { message: 'Missing search query' } });
      const supplier = await supplierFrom(db, req.query.supplierId);
      const data = await cj.searchProducts(db, q, { page: parseInt(req.query.page) || 1, size: Math.min(50, parseInt(req.query.size) || 20) }, supplier);
      return res.status(200).json({ data });
    }

    /* POST /admin/supplier-products { supplierId, pid, name, image, price, vid, category } -> import */
    if (req.method === 'POST') {
      const b = req.body || {};
      if (!b.pid || !b.name) return res.status(400).json({ error: { message: 'pid and name are required' } });
      const supplier = await supplierFrom(db, b.supplierId);
      const supplierId = supplier ? supplier.id : null;

      /* One product per CJ item (per supplier): a second click after the
         request finished used to create a duplicate listing with the same SKU. */
      const existing = await db.collection('products').where('supplierPid', '==', String(b.pid)).limit(5).get();
      const clash = existing.docs.find((doc) => {
        const d = doc.data();
        return String(d.supplierId || '') === String(supplierId || '');
      });
      if (clash) return res.status(409).json({ error: { message: 'Already imported as product ' + clash.id } });

      const settings = supplier && supplier.credentials ? supplier : ((await cj.getSettings(db)) || {});
      const markup = Math.max(1, parseFloat(b.markup) || Number(settings.markup) || 2);

      /* Pull the full CJ detail so gallery, description, variants, variant
         ids and real inventory come in. A search row carries none of those -
         importing from it produced products that could never be fulfilled.
         If the detail call fails the summary import still goes through. */
      let detail = null;
      try {
        detail = await cj.getProductDetail(db, b.pid, supplier);
      } catch (detailError) {
        console.warn('[supplier-products] CJ detail fetch failed:', detailError.message);
      }

      const name = (detail && detail.name) || b.name;
      const images = detail && detail.images.length ? detail.images : (b.image ? [b.image] : []);
      const unitPrice = (detail && detail.variants[0] && detail.variants[0].price) || parseFloat(b.price) || 0;
      const price = Math.round(unitPrice * markup * 100) / 100;
      const stock = detail && detail.inventory != null ? detail.inventory : 999;
      const firstVid = (detail && detail.variants[0] && detail.variants[0].vid) || b.vid || null;

      const ref = await db.collection('products').add({
        name,
        description: (detail && detail.description ? detail.description.slice(0, 2000) : 'Imported from ' + (supplier ? supplier.name : 'CJ Dropshipping')),
        price,
        image: images[0] || '',
        images,
        category: (detail && detail.category) || b.category || 'General',
        stock,
        status: 'active',
        brand: supplier ? supplier.name : 'CJ',
        sku: b.pid,
        searchTerms: String(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
        supplier: supplier ? supplier.name : 'cj',
        supplierId,
        supplierPid: b.pid,
        supplierVid: firstVid,
        supplierVariants: detail ? detail.variants.map((v) => ({ vid: v.vid, name: v.name, sku: v.sku, price: v.price })) : [],
        supplierStockAt: detail && detail.inventory != null ? new Date().toISOString() : null,
        createdAt: new Date().toISOString(),
      });
      return res.status(201).json({ data: { id: ref.id, supplierId } });
    }

    res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Supplier products error:', error);
    res.status(error.status || 500).json({ error: { message: error.message || 'Internal server error' } });
  }
};
