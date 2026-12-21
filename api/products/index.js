const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { normalizeOpsFields } = require('../_lib/product-ops');

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 60)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const { db } = initFirebase();

    if (req.method === 'GET') {
      const { page = 1, limit = 20, category, minPrice, maxPrice, search, sort, status = 'active' } = req.query;

      let searchTokens = [];
      if (req.query.search) {
        searchTokens = String(req.query.search).toLowerCase().split(/\s+/).filter(Boolean);
      }

      // Base scoped query (status + optional category).
      const buildBaseQuery = () => {
        let q = db.collection('products');
        if (status !== 'all') q = q.where('status', '==', status);
        if (category) q = q.where('category', '==', category);
        return q;
      };

      // Search path: first token uses the indexed searchTerms (array-contains);
      // if the needed composite index isn't deployed yet, gracefully fall back
      // to a full in-memory scan so the storefront keeps working.
      let snapshot;
      if (searchTokens.length) {
        try {
          let q = buildBaseQuery().where('searchTerms', 'array-contains', searchTokens[0]);
          snapshot = await q.get();
        } catch (err) {
          snapshot = null;
        }
      }
      if (!snapshot) {
        snapshot = await buildBaseQuery().get();
      }
      let products = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      if (minPrice) products = products.filter(p => p.price >= parseFloat(minPrice));
      if (maxPrice) products = products.filter(p => p.price <= parseFloat(maxPrice));
      if (searchTokens.length) {
        products = products.filter(p => {
          const hay = ((p.name || '') + ' ' + (p.description || '') + ' ' + (p.brand || '') + ' ' +
            String((p.searchTerms || []).join(' '))).toLowerCase();
          return searchTokens.every(t => hay.indexOf(t) !== -1);
        });
      }

      if (sort === 'price_asc') products.sort((a, b) => a.price - b.price);
      else if (sort === 'price_desc') products.sort((a, b) => b.price - a.price);
      else if (sort === 'newest') products.sort((a, b) => {
        const aTime = a.createdAt ? (typeof a.createdAt === 'string' ? new Date(a.createdAt).getTime() : a.createdAt.seconds * 1000) : 0;
        const bTime = b.createdAt ? (typeof b.createdAt === 'string' ? new Date(b.createdAt).getTime() : b.createdAt.seconds * 1000) : 0;
        return bTime - aTime;
      });
      else if (sort === 'rating') products.sort((a, b) => (b.rating || 0) - (a.rating || 0));
      else if (sort === 'name') products.sort((a, b) =>
        (a.nameLower || (a.name || '').toLowerCase()).localeCompare(b.nameLower || (b.name || '').toLowerCase()));
      else products.sort((a, b) => {
        const aTime = a.createdAt ? (typeof a.createdAt === 'string' ? new Date(a.createdAt).getTime() : a.createdAt.seconds * 1000) : 0;
        const bTime = b.createdAt ? (typeof b.createdAt === 'string' ? new Date(b.createdAt).getTime() : b.createdAt.seconds * 1000) : 0;
        return bTime - aTime;
      });

      const total = products.length;
      const p = parseInt(page);
      const l = parseInt(limit);
      const paginated = products.slice((p - 1) * l, p * l);

      return res.status(200).json({
        data: paginated,
        pagination: { page: p, limit: l, total, pages: Math.ceil(total / l) },
      });
    }

    if (req.method === 'POST') {
      const adminUser = await requireAdmin(req, res);
      if (!adminUser) return;

      const { name, description, price, originalPrice, category, brand, stock, images, image, features,
        sku, tags, specs, variants, supplierId, badge, emoji, seo, status: prodStatus, clientId } = req.body;

      if (!name || price === undefined) {
        return res.status(400).json({ error: { message: 'Name and price are required' } });
      }

      /* The admin dashboard passes its local product id so the row it just
         created and this document share one identity - content, briefs and
         relations keyed by that id then resolve without a mapping table. */
      let requestedId = null;
      if (clientId !== undefined && clientId !== null && String(clientId).trim() !== '') {
        requestedId = String(clientId).trim().slice(0, 100);
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(requestedId)) {
          return res.status(400).json({ error: { message: 'clientId must be alphanumeric (dashes and underscores allowed)' } });
        }
        const clash = await db.collection('products').doc(requestedId).get();
        if (clash.exists) {
          return res.status(409).json({ error: { message: 'A product with that id already exists - reload the catalog and retry' } });
        }
      }

      const productData = {
        name,
        description: description || '',
        price: parseFloat(price),
        originalPrice: originalPrice ? parseFloat(originalPrice) : null,
        category: category || 'general',
        brand: brand || '',
        stock: parseInt(stock) || 0,
        image: image || '',
        images: Array.isArray(images) ? images.filter(Boolean).slice(0, 20) : [],
        features: Array.isArray(features) ? features.filter(Boolean).slice(0, 40) : [],
        sku: sku || '',
        tags: Array.isArray(tags) ? tags.filter(Boolean).slice(0, 30) : [],
        specs: Array.isArray(specs) ? specs.slice(0, 60) : [],
        variants: Array.isArray(variants) ? variants.slice(0, 40) : [],
        supplierId: supplierId || null,
        badge: badge || null,
        emoji: emoji || '',
        seo: seo && typeof seo === 'object' ? seo : null,
        /* Rating aggregates are server-owned: they are derived from real
           reviews and never accepted from a client payload. */
        rating: 0,
        reviewCount: 0,
        status: prodStatus || 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      /* F7: reorder point / lead time / cost price (admin-only fields). */
      Object.assign(productData, normalizeOpsFields(req.body));
      if (productData.costPrice === undefined) delete productData.costPrice;
      if (productData.reorderPoint === undefined) delete productData.reorderPoint;
      if (productData.leadTimeDays === undefined) delete productData.leadTimeDays;

      const docRef = requestedId
        ? (await db.collection('products').doc(requestedId).set(productData), { id: requestedId })
        : await db.collection('products').add(productData);
      return res.status(201).json({ data: { id: docRef.id, ...productData } });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Products error:', error);
    res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
