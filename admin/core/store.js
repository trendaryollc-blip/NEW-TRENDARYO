/**
 * TRENDARYO ADMIN - Data Layer (offline-first)
 * Single source of truth for every module in the admin app.
 *
 * Design rules (matching the storefront):
 *  - localStorage is the database; nothing here needs a server.
 *  - products-data.js stays the catalogue source of truth; admin edits
 *    live in an override layer that BOTH this file and products-data.js
 *    read, so changes made here appear on the live shop instantly.
 *  - Orders reuse the storefront OrdersStore key (trendaryo_orders),
 *    plus a status history trail per order.
 *  - Every mutating action is written to the activity log.
 */
(function () {
    'use strict';

var K = {
        settings: 'trendaryo_admin_settings',
        products: 'trendaryo_admin_products',
        customers: 'trendaryo_admin_customers',
        /* Admin-typed contacts live apart from the server mirror so a
           hydration can never wipe them, and removals of server contacts
           are remembered as tombstones (otherwise they reappear on reload). */
        manualCustomers: 'trendaryo_admin_manual_customers',
        customerTombs: 'trendaryo_admin_customer_tombstones',
        content: 'trendaryo_admin_content',
        blog: 'trendaryo_admin_blog',
        ai: 'trendaryo_admin_ai',
        log: 'trendaryo_admin_log',
        creds: 'trendaryo_admin_creds',
        orders: 'trendaryo_orders',
        newsletter: 'trendaryo_newsletter',
        reviews: 'trendaryo_reviews',
        suppliers: 'trendaryo_admin_suppliers'
    };

    function read(key, fallback) {
        try {
            var v = JSON.parse(localStorage.getItem(key) || 'null');
            return v == null ? fallback : v;
        } catch (e) { return fallback; }
    }
    function write(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); return true; }
        catch (e) { return false; }
    }
    function uid(prefix) {
        return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    }
    function now() { return new Date().toISOString(); }

    var S = { K: K, uid: uid, now: now, read: read, write: write };
    window.TrendaryoAdminStore = S;

    /* ================= ACTIVITY LOG ================= */

    S.log = function (action, detail) {
        var list = read(K.log, []);
        list.unshift({ id: uid('log'), at: now(), actor: localStorage.getItem('adminEmail') || 'admin', action: action, detail: detail || '' });
        if (list.length > 500) list.length = 500;
        write(K.log, list);
    };

    S.logs = function (limit) {
        var list = read(K.log, []);
        return limit ? list.slice(0, limit) : list;
    };

    S.clearLogs = function () { write(K.log, []); };

    /* ================= SETTINGS ================= */

    var DEFAULTS = {
        storeName: 'Trendaryo',
        lowStock: 8,
        currency: 'USD',
        announcement: '',            /* empty = keep the built-in rotating bar */
        aiProvider: 'offline',       /* offline | openai | openrouter | groq | gemini | anthropic */
        aiKey: '',
        aiModel: '',
        aiTone: 'confident',         /* confident | luxury | technical | friendly */
        seeded: false
    };

    S.settings = function () {
        var s = read(K.settings, {});
        var out = {}, k;
        for (k in DEFAULTS) out[k] = DEFAULTS[k];
        for (k in s) out[k] = s[k];
        return out;
    };

    S.saveSettings = function (patch) {
        var s = read(K.settings, {}), k;
        for (k in patch) s[k] = patch[k];
        write(K.settings, s);
        S.log('settings.updated', Object.keys(patch).join(', '));
        return s;
    };

    /* ================= PRODUCTS =================
       Override layer consumed by products-data.js too. */

    function overrides() {
        var o = read(K.products, null);
        if (!o || typeof o !== 'object') o = { v: 1, overrides: {}, deleted: [], added: [] };
        if (!o.overrides) o.overrides = {};
        if (!o.deleted) o.deleted = [];
        if (!o.added) o.added = [];
        return o;
    }
    function saveOverrides(o) { write(K.products, o); }

    function P() { return window.TrendaryoProducts; }

    /* Stable integer from an opaque string id (cosmetic stock fallback only) */
    function idHash(v) {
        var s = String(v === null || v === undefined ? '' : v), h = 0, i;
        for (i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
        return h;
    }

    function decorate(p) {
        var o = overrides();
        var ov = o.overrides[p.id];
        var out = {};
        var k;
        for (k in p) out[k] = p[k];
        if (ov) for (k in ov) out[k] = ov[k];
        out._stock = (ov && ov.stock != null) ? ov.stock : (p.stock != null ? p.stock : ((idHash(p.id) % 5 === 0) ? 3 : 24));
        /* True when _stock is the cosmetic estimate, not a real count. The
           editor must not persist the estimate as stock on an unrelated save. */
        out._stockFallback = !(ov && ov.stock != null) && p.stock == null;
        out._overridden = !!ov;
        out._added = false;
        return out;
    }

    /* Merged catalogue: base products (minus deleted) + admin-added products. */
    S.products = function () {
        var o = overrides();
        var del = {}, i;
        for (i = 0; i < o.deleted.length; i++) del[o.deleted[i]] = 1;
        var list = [];
        var base = P() ? P().all() : [];
        for (i = 0; i < base.length; i++) {
            if (del[base[i].id]) continue;
            list.push(decorate(base[i]));
        }
        for (i = 0; i < o.added.length; i++) {
            var a = {};
            var src = o.added[i], k;
            for (k in src) a[k] = src[k];
            a._stock = (a.stock != null) ? a.stock : 24;
            a._stockFallback = a.stock == null;
            /* Display defaults only - never persisted as if they were real
               aggregates (the server owns rating/reviewCount). */
            if (a.rating == null) a.rating = 0;
            if (a.reviews == null) a.reviews = 0;
            a._overridden = false;
            a._added = true;
            list.push(a);
        }
        return list;
    };

S.product = function (id) {
        var s = String(id);
        var list = S.products();
        for (var i = 0; i < list.length; i++) if (String(list[i].id) === s) return list[i];
        return null;
    };

    /* ---- product mutations ---- */

    var EDITABLE = ['name', 'description', 'price', 'oldPrice', 'badge', 'emoji', 'image', 'images',
        'stock', 'hidden', 'seo', 'category', 'brand', 'sku', 'tags', 'specs', 'variants',
        'supplierId', 'features',
        /* Ops fields the editor submits - dropping them locally made the next
           save send the stale value back over the server's. */
        'costPrice', 'reorderPoint', 'leadTimeDays'];

S.saveProduct = function (id, patch) {
        var o = overrides();
        var sId = String(id);
        var addedIdx = -1, i;
        for (i = 0; i < o.added.length; i++) if (String(o.added[i].id) === sId) addedIdx = i;
        if (addedIdx >= 0) {
            for (var k in patch) if (EDITABLE.indexOf(k) >= 0) o.added[addedIdx][k] = patch[k];
            o.added[addedIdx].updatedAt = now();
        } else {
            var ov = o.overrides[sId] || {};
            for (var k2 in patch) if (EDITABLE.indexOf(k2) >= 0) ov[k2] = patch[k2];
            /* null price restores the base catalogue value */
            if (patch.price === null) delete ov.price;
            if (patch.oldPrice === null) delete ov.oldPrice;
            if (patch.badge === null) delete ov.badge;
            o.overrides[sId] = ov;
        }
        saveOverrides(o);
        S.log('product.updated', '#' + id + ' (' + Object.keys(patch).join(', ') + ')');
        return S.product(id);
    };

    S.addProduct = function (p) {
        var o = overrides();
        var maxId = 100;
        var i;
        for (i = 0; i < o.added.length; i++) if (o.added[i].id > maxId) maxId = o.added[i].id;
        var base = P() ? P().all() : [];
        for (i = 0; i < base.length; i++) if (base[i].id > maxId) maxId = base[i].id;
        p.id = maxId + 1;
        p.createdAt = now();
        o.added.push(p);
        saveOverrides(o);
        S.log('product.added', '#' + p.id + ' ' + (p.name || ''));
        return p;
    };

S.deleteProduct = function (id) {
        var o = overrides();
        var idx = -1, i;
        for (i = 0; i < o.added.length; i++) if (String(o.added[i].id) === String(id)) idx = i;
        if (idx >= 0) { o.added.splice(idx, 1); }
        else if (o.deleted.indexOf(id) < 0) o.deleted.push(id);
        delete o.overrides[String(id)];
        saveOverrides(o);
        S.log('product.deleted', '#' + id);
    };

    S.setStock = function (id, n) {
        return S.saveProduct(id, { stock: Math.max(0, parseInt(n, 10) || 0) });
    };

    S.resetProducts = function () {
        write(K.products, { v: 1, overrides: {}, deleted: [], added: [] });
        S.log('products.reset', 'override layer cleared');
    };

    S.lowStock = function () {
        var th = S.settings().lowStock;
        var list = [], i;
        var all = S.products();
        for (i = 0; i < all.length; i++) if (all[i]._stock <= th) list.push(all[i]);
        return list;
    };

    S.seoState = function (p) {
        var s = p && p.seo;
        if (!s || (!s.metaTitle && !s.metaDescription)) return 'missing';
        if (s.metaTitle && s.metaDescription && s.keywords && s.keywords.length) return 'full';
        return 'partial';
    };

    S.applySeo = function (id, seo) {
        return S.saveProduct(id, { seo: seo });
    };

    S.seoAudit = function () {
        var all = S.products();
        var full = 0, partial = 0, missing = 0, i;
        for (i = 0; i < all.length; i++) {
            var st = S.seoState(all[i]);
            if (st === 'full') full++; else if (st === 'partial') partial++; else missing++;
        }
        return { full: full, partial: partial, missing: missing, total: all.length };
    };

    /* ================= ORDERS ================= */

    /* Mirrors the server state machine in api/_lib/order-state.js. The old
       array started at 'processing', so pending/confirmed orders - every new
       order - had no next stage, showed "Journey complete" and were not
       counted as open. */
    S.STATUS_FLOW = ['pending', 'confirmed', 'processing', 'packed', 'shipped', 'delivered'];
    S.OPEN_STATUSES = ['pending', 'confirmed', 'processing', 'packed', 'shipped'];

    S.orders = function () {
        var T = window.TrendaryoOrders;
        var list = T ? T.list() : read(K.orders, []);
        var i;
        for (i = 0; i < list.length; i++) {
            if (!list[i].history) list[i].history = [{ status: list[i].status, at: list[i].date || now() }];
        }
        return list;
    };

    S.order = function (id) {
        var q = String(id || '').toUpperCase();
        var list = S.orders();
        for (var i = 0; i < list.length; i++) if (String(list[i].id).toUpperCase() === q) return list[i];
        return null;
    };

    S.setOrderStatus = function (id, status) {
        var list = read(K.orders, []);
        var hit = null, i;
        for (i = 0; i < list.length; i++) {
            if (String(list[i].id).toUpperCase() === String(id).toUpperCase()) { hit = list[i]; break; }
        }
        if (!hit) return null;
        hit.status = status;
        if (!hit.history) hit.history = [];
        hit.history.push({ status: status, at: now() });
        write(K.orders, list);
        S.log('order.status', hit.id + ' -> ' + status);
        return hit;
    };

    S.bulkOrderStatus = function (ids, status) {
        var n = 0, i;
        for (i = 0; i < ids.length; i++) { if (S.setOrderStatus(ids[i], status)) n++; }
        return n;
    };

    S.seedDemoOrders = function () {
        localStorage.removeItem(K.orders);
        var T = window.TrendaryoOrders;
        if (T) T.seedIfEmpty();
        S.log('orders.reseeded', 'demo orders regenerated');
    };

    var DAY = 86400000;

    /* The storefront seeds two sample orders (TRD-DEMO-...) so a fresh visit
       never looks broken. They are not sales and must never inflate revenue. */
    function isDemoOrder(o) { return /^TRD-DEMO-/i.test(String((o && o.id) || '')); }
    S.isDemoOrder = isDemoOrder;

    S.orderKpis = function () {
        var list = S.orders();
        var k = { total: 0, revenue: 0, units: 0, open: 0, paid: 0, byStatus: {}, stuck: [] };
        var i, j, cut = Date.now() - 3 * DAY;
        for (i = 0; i < list.length; i++) {
            var o = list[i];
            if (isDemoOrder(o)) continue;
            k.total++;
            if (o.status !== 'cancelled' && o.status !== 'refunded') {
                k.revenue += (o.total || 0);
                k.paid++;
                k.units += (o.items || []).reduce(function (s, it) { return s + (it.qty || 1); }, 0);
            }
            k.byStatus[o.status] = (k.byStatus[o.status] || 0) + 1;
            if (S.OPEN_STATUSES.indexOf(o.status) >= 0) k.open++;
            if (o.status === 'processing' && new Date(o.date).getTime() < cut) k.stuck.push(o);
        }
        /* AOV = revenue / the orders that produced it. Dividing by delivered
           (or total) made the number jump 5x after one delivery. */
        k.aov = k.paid ? k.revenue / k.paid : 0;
        return k;
    };

    S.revenueSeries = function (days) {
        days = days || 14;
        var list = S.orders();
        var out = [], i, d;
        for (i = days - 1; i >= 0; i--) {
            d = new Date(Date.now() - i * DAY);
            out.push({
                label: (d.getMonth() + 1) + '/' + d.getDate(),
                value: 0
            });
        }
        for (i = 0; i < list.length; i++) {
            if (isDemoOrder(list[i])) continue;
            if (list[i].status === 'cancelled' || list[i].status === 'refunded') continue;
            var when = new Date(list[i].date).setHours(0, 0, 0, 0);
            for (var j = 0; j < out.length; j++) {
                var slot = new Date(Date.now() - (days - 1 - j) * DAY).setHours(0, 0, 0, 0);
                if (when === slot) out[j].value += list[i].total || 0;
            }
        }
        return out;
    };

    S.topProducts = function (n) {
        var list = S.orders();
        var map = {}, i, j;
        for (i = 0; i < list.length; i++) {
            if (isDemoOrder(list[i])) continue;
            if (list[i].status === 'cancelled' || list[i].status === 'refunded') continue;
            var items = list[i].items || [];
            for (j = 0; j < items.length; j++) {
                var key = items[j].id;
                if (!map[key]) map[key] = { id: key, name: items[j].name, units: 0, revenue: 0 };
                map[key].units += items[j].qty || 1;
                map[key].revenue += (items[j].price || 0) * (items[j].qty || 1);
            }
        }
        var arr = [];
        for (var k in map) arr.push(map[k]);
        arr.sort(function (a, b) { return b.units - a.units; });
        return arr.slice(0, n || 6);
    };

    /* ================= CUSTOMERS =================
       A ledger assembled from every real signal the storefront leaves:
       admin-added contacts, newsletter emails, signed-in account data and
       order buyers. No demo contacts — the ledger starts empty. */

    function cKey(name, city) {
        return String(name || '').trim().toLowerCase() + '|' + String(city || '').trim().toLowerCase();
    }

    /* Kept for structural compatibility: nothing is seeded any more, the
       ledger only grows from real signals. */
    var DEMO_CUSTOMERS = [];

    function ensureCustomerSeed() {
        var stored = read(K.customers, null);
        if (stored && stored.length) return;
        if (!DEMO_CUSTOMERS.length) return;
        write(K.customers, []);
    }

    S.customers = function () {
        ensureCustomerSeed();
        var stored = read(K.customers, []).concat(read(K.manualCustomers, []));
        var list = [], byKey = {}, byEmail = {}, i;
        /* One person can arrive as a server account, a manual contact, a
           newsletter signup and an order buyer. Index both by email and by
           name+city so those signals merge into one ledger row instead of
           four duplicates. */
        function index(c) {
            byKey[cKey(c.name, c.city)] = c;
            if (c.email) byEmail[String(c.email).toLowerCase()] = c;
        }
        for (i = 0; i < stored.length; i++) {
            var row = stored[i];
            var rowEmail = String(row.email || '').toLowerCase();
            var exist = rowEmail ? byEmail[rowEmail] : byKey[cKey(row.name, row.city)];
            if (exist) {
                if (!exist.name && row.name) exist.name = row.name;
                if (!exist.city && row.city) exist.city = row.city;
                if (!exist.country && row.country) exist.country = row.country;
                if (row.note && String(exist.note || '').indexOf(row.note) < 0) exist.note = exist.note ? exist.note + ' ' + row.note : row.note;
                if (row.createdAt && (!exist.createdAt || row.createdAt < exist.createdAt)) exist.createdAt = row.createdAt;
                if (exist.sources.indexOf('admin') < 0 && row.source !== 'demo') exist.sources.push('admin');
                index(exist);
                continue;
            }
            var c = { id: row.id, name: row.name || '', email: row.email || '', city: row.city || '', country: row.country || '', note: row.note || '', createdAt: row.createdAt || null, sources: ['admin'], orders: 0, spend: 0, lastAt: null };
            if (row.source === 'demo') c.sources = ['demo'];
            list.push(c);
            index(c);
        }
        /* newsletter signals */
        var nl = S.newsletter();
        for (i = 0; i < nl.length; i++) {
            var email = String(nl[i] || '').toLowerCase();
            if (!email) continue;
            var hit = byEmail[email];
            if (hit) { if (hit.sources.indexOf('newsletter') < 0) hit.sources.push('newsletter'); }
            else {
                var nc = { id: 'nl-' + i, name: '', email: email, city: '', country: '', note: '', createdAt: null, sources: ['newsletter'], orders: 0, spend: 0, lastAt: null };
                list.push(nc);
                index(nc);
            }
        }
        /* signed-in account (if this browser holds one) */
        var acct = null;
        try { acct = JSON.parse(localStorage.getItem('user') || 'null'); } catch (e) { acct = null; }
        if (acct && acct.email) {
            var found = byEmail[String(acct.email).toLowerCase()];
            if (found && found.sources.indexOf('account') < 0) found.sources.push('account');
            else if (!found) {
                var ac = { id: 'acct', name: acct.displayName || acct.name || '', email: acct.email, city: '', country: '', note: '', createdAt: null, sources: ['account'], orders: 0, spend: 0, lastAt: null };
                list.push(ac);
                index(ac);
            }
        }
        /* order buyers */
        var orders = S.orders();
        for (i = 0; i < orders.length; i++) {
            var o = orders[i];
            if (isDemoOrder(o)) continue;
            var sh = o.shipping || {};
            var shEmail = String(sh.email || '').toLowerCase();
            var c2 = shEmail ? byEmail[shEmail] : byKey[cKey(sh.name, sh.city)];
            if (!c2) {
                c2 = { id: 'buyer-' + i, name: sh.name || 'Guest', email: sh.email || '', city: sh.city || '', country: sh.country || '', note: '', createdAt: o.date, sources: ['orders'], orders: 0, spend: 0, lastAt: null };
                list.push(c2);
                index(c2);
            }
            if (c2.sources.indexOf('orders') < 0) c2.sources.push('orders');
            if (o.status !== 'cancelled' && o.status !== 'refunded') {
                c2.orders += 1;
                c2.spend += (o.total || 0);
            }
            var d = new Date(o.date || now()).getTime();
            if (!c2.lastAt || d > new Date(c2.lastAt).getTime()) c2.lastAt = o.date;
        }
        list.sort(function (a, b) { return b.spend - a.spend || b.orders - a.orders; });
        return list;
    };

    S.addCustomer = function (c) {
        var list = read(K.manualCustomers, []);
        list.push({ id: uid('cus'), name: c.name || '', email: c.email || '', city: c.city || '', country: c.country || '', note: c.note || '', source: 'admin', createdAt: now() });
        write(K.manualCustomers, list);
        S.log('customer.added', c.name || c.email || '');
    };

    S.removeCustomer = function (id) {
        var manual = read(K.manualCustomers, []);
        var kept = [], removedManual = false, i;
        for (i = 0; i < manual.length; i++) {
            if (String(manual[i].id) === String(id)) removedManual = true;
            else kept.push(manual[i]);
        }
        if (removedManual) {
            write(K.manualCustomers, kept);
        } else {
            /* Server-derived contact: remember the removal, or the next
               hydration resurrects it. */
            var mirror = read(K.customers, []);
            var out = [];
            for (i = 0; i < mirror.length; i++) if (String(mirror[i].id) !== String(id)) out.push(mirror[i]);
            write(K.customers, out);
            var tombs = read(K.customerTombs, []);
            if (tombs.indexOf(String(id)) < 0) tombs.push(String(id));
            write(K.customerTombs, tombs);
        }
        S.log('customer.removed', String(id));
    };

    S.customerTombstones = function () { return read(K.customerTombs, []); };

    S.customerOrders = function (name, city) {
        var k = cKey(name, city);
        var list = S.orders();
        var out = [], i;
        for (i = 0; i < list.length; i++) {
            var sh = list[i].shipping || {};
            if (cKey(sh.name, sh.city) === k) out.push(list[i]);
        }
        return out;
    };

    /* ================= REVIEWS ================= */

    S.reviews = function () { return read(K.reviews, []); };

    S.deleteReview = function (id) {
        var list = read(K.reviews, []);
        var out = [], i;
        for (i = 0; i < list.length; i++) if (String(list[i].id) !== String(id)) out.push(list[i]);
        write(K.reviews, out);
        S.log('review.deleted', String(id));
    };

    S.reviewKpis = function () {
        var list = S.reviews();
        var sum = 0, i, low = [];
        for (i = 0; i < list.length; i++) {
            sum += (list[i].rating || 0);
            if ((list[i].rating || 5) <= 2) low.push(list[i]);
        }
        return { total: list.length, avg: list.length ? sum / list.length : 0, low: low };
    };

    /* ================= SUPPLIERS =================
       Hydrated from /api/admin/suppliers; credentials never reach the client. */

    S.suppliers = function () { return read(K.suppliers, []); };

    S.supplier = function (id) {
        var list = S.suppliers();
        for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
        return null;
    };

    /* ================= NEWSLETTER ================= */

    S.newsletter = function () { return read(K.newsletter, []); };

    S.newsletterAdd = function (email) {
        email = String(email || '').trim().toLowerCase();
        /* The list feeds real campaigns - garbage addresses never enter it. */
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
        var list = S.newsletter();
        if (list.indexOf(email) >= 0) return false;
        list.push(email);
        write(K.newsletter, list);
        S.log('newsletter.added', email);
        return true;
    };

    S.newsletterRemove = function (email) {
        var list = S.newsletter();
        var idx = list.indexOf(String(email || '').toLowerCase());
        if (idx < 0) return false;
        list.splice(idx, 1);
        write(K.newsletter, list);
        S.log('newsletter.removed', email);
        return true;
    };

    /* ================= CONTENT DRAFTS ================= */

    S.drafts = function () { return read(K.content, []); };

    S.saveDraft = function (d) {
        var list = S.drafts();
        if (d.id) {
            for (var i = 0; i < list.length; i++) {
                if (list[i].id === d.id) { for (var k in d) list[i][k] = d[k]; list[i].updatedAt = now(); write(K.content, list); return list[i]; }
            }
        }
        d.id = uid('dft');
        d.createdAt = now();
        d.updatedAt = d.createdAt;
        list.unshift(d);
        write(K.content, list);
        S.log('draft.saved', (d.type || 'draft') + ': ' + (d.title || '').slice(0, 60));
        return d;
    };

S.deleteDraft = function (id) {
        var list = S.drafts();
        var out = [], i;
        for (i = 0; i < list.length; i++) if (list[i].id !== id) out.push(list[i]);
        write(K.content, out);
        S.log('draft.deleted', String(id));
    };

    /* ================= BLOG ================= */

    S.blogPosts = function () { return read(K.blog, []); };

    S.blogPost = function (id) {
        var s = String(id);
        var list = S.blogPosts();
        for (var i = 0; i < list.length; i++) if (String(list[i].id) === s || String(list[i].slug) === s) return list[i];
        return null;
    };

    S.saveBlogPost = function (id, patch) {
        var list = S.blogPosts();
        var sId = String(id);
        var idx = -1, i;
        for (i = 0; i < list.length; i++) if (String(list[i].id) === sId || String(list[i].slug) === sId) { idx = i; break; }
        if (idx >= 0) {
            for (var k in patch) list[idx][k] = patch[k];
            list[idx].updatedAt = now();
            write(K.blog, list);
            S.log('blog.updated', '#' + id + ' (' + Object.keys(patch).join(', ') + ')');
            return list[idx];
        }
        return null;
    };

    S.addBlogPost = function (p) {
        var list = S.blogPosts();
        var maxId = 0, i;
        for (i = 0; i < list.length; i++) {
            var n = parseInt(String(list[i].id).replace(/\D/g, ''), 10);
            if (!isNaN(n) && n > maxId) maxId = n;
        }
        var id = 'b' + (maxId + 1);
        var slug = p.slug || slugify(p.title || 'post');
        var exists = true, counter = 1;
        while (exists) {
            exists = false;
            for (i = 0; i < list.length; i++) if (list[i].slug === slug) { exists = true; slug = slug + '-' + counter++; break; }
        }
        p.id = id;
        p.slug = slug;
        p.views = p.views || 0;
        p.createdAt = now();
        p.updatedAt = p.createdAt;
        p.publishedAt = p.status === 'published' ? p.createdAt : null;
        list.unshift(p);
        write(K.blog, list);
        S.log('blog.added', '#' + id + ' ' + (p.title || ''));
        return p;
    };

    S.deleteBlogPost = function (id) {
        var list = S.blogPosts();
        var sId = String(id);
        var out = [], i;
        for (i = 0; i < list.length; i++) if (String(list[i].id) !== sId && String(list[i].slug) !== sId) out.push(list[i]);
        write(K.blog, out);
        S.log('blog.deleted', '#' + id);
    };

    S.blogSeoState = function (p) {
        var s = p && p.seo;
        if (!s || (!s.metaTitle && !s.metaDescription)) return 'missing';
        if (s.metaTitle && s.metaDescription && s.keywords && s.keywords.length) return 'full';
        return 'partial';
    };

    S.applyBlogSeo = function (id, seo) {
        return S.saveBlogPost(id, { seo: seo });
    };

    S.blogAudit = function () {
        var all = S.blogPosts();
        var full = 0, partial = 0, missing = 0, i;
        for (i = 0; i < all.length; i++) {
            var st = S.blogSeoState(all[i]);
            if (st === 'full') full++; else if (st === 'partial') partial++; else missing++;
        }
        return { full: full, partial: partial, missing: missing, total: all.length };
    };

    function slugify(text) {
        return String(text || '').toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
    }

    /* ================= AI HISTORY ================= */

    S.aiHistory = function () { return read(K.ai, []); };

    S.aiAdd = function (e) {
        var list = S.aiHistory();
        e.id = uid('ai');
        e.at = now();
        list.unshift(e);
        if (list.length > 200) list.length = 200;
        write(K.ai, list);
        return e;
    };

    S.aiUpdate = function (id, patch) {
        var list = S.aiHistory();
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) { for (var k in patch) list[i][k] = patch[k]; write(K.ai, list); return list[i]; }
        }
        return null;
    };

    S.aiClear = function () { write(K.ai, []); };

    /* ================= CSV EXPORT ================= */

    S.csv = function (rows, filename) {
        if (!rows || !rows.length) return false;
        var cols = Object.keys(rows[0]);
        function cell(v) {
            var s = String(v == null ? '' : v);
            /* Spreadsheet formula injection: Excel/Sheets execute cells that
               start with = + - @ (or a control char). Prefix a quote so an
               exported customer name can never become a formula. */
            if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
            return (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }
        var lines = [cols.join(',')];
        for (var i = 0; i < rows.length; i++) {
            var line = [];
            for (var j = 0; j < cols.length; j++) line.push(cell(rows[i][cols[j]]));
            lines.push(line.join(','));
        }
        var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = (filename || 'export') + '-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 400);
        S.log('data.exported', filename + ' (' + rows.length + ' rows)');
        return true;
    };

    /* ================= DANGER ZONE ================= */

S.resetAll = function () {
        var keys = [K.settings, K.products, K.customers, K.manualCustomers, K.customerTombs,
            K.content, K.blog, K.ai, K.log, K.creds, K.orders, K.newsletter, K.reviews];
        var i;
        for (i = 0; i < keys.length; i++) {
            try { localStorage.removeItem(keys[i]); } catch (e) { /* storage blocked */ }
        }
        /* Sweep the rest of this store's cache (catalog cache, paging cursors,
           versions) - "Wipe ALL admin data" left those behind. */
        try {
            var extra = [];
            for (i = 0; i < localStorage.length; i++) {
                var key = localStorage.key(i);
                if (key && key.indexOf('trendaryo_') === 0) extra.push(key);
            }
            for (i = 0; i < extra.length; i++) localStorage.removeItem(extra[i]);
        } catch (e) { /* storage blocked */ }
    };

})();
