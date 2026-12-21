/**
 * TRENDARYO ADMIN - Suppliers
 * Multi-supplier registry: connect CJ accounts or manual suppliers, set the
 * routing rules, import from a supplier's catalogue, forward orders and watch
 * the supplier SLA scorecard.
 *
 * Data: /api/admin/suppliers, /api/admin/supplier-orders,
 *       /api/admin/supplier-products, /api/admin/supplier-sync,
 *       /api/admin/supplier-sla
 */
(function () {
    'use strict';

    var V = window.TrendaryoAdminViews;
    var U = V.util;

    function app() { return window.TrendaryoAdminApp; }
    function A() { return window.TrendaryoAdmin; }
    function api() { return window.API; }

    var st = {
        suppliers: [],
        orders: [],
        loading: true,
        loaded: false,
        ordersLoading: false,
        error: '',
        ordersError: '',
        syncMsg: '',
        syncing: false,
        root: null,
        ctx: null
    };

    /* ================= helpers ================= */

    function typeBadge(s) {
        return s.type === 'cj'
            ? '<span class="badge badge--info">CJ API</span>'
            : '<span class="badge badge--neutral">Manual</span>';
    }

    function statusBadge(status) {
        var map = { active: 'badge--ok', paused: 'badge--warn', disconnected: 'badge--neutral' };
        return '<span class="badge ' + (map[status] || 'badge--neutral') + '"><span class="badge__dot"></span>' + app().esc(status || 'active') + '</span>';
    }

    function orderStatusBadge(status) {
        var map = { pending: 'badge--warn', submitted: 'badge--info', shipped: 'badge--ok', delivered: 'badge--ok', failed: 'badge--danger', cancelled: 'badge--neutral' };
        return '<span class="badge ' + (map[status] || 'badge--neutral') + '">' + app().esc(status || '-') + '</span>';
    }

    function shortList(list, n) {
        list = list || [];
        if (!list.length) return '';
        var shown = list.slice(0, n || 4).map(function (x) { return '<span class="badge badge--neutral">' + app().esc(x) + '</span>'; }).join(' ');
        return shown + (list.length > (n || 4) ? ' <span class="fs-xs t-mute">+' + (list.length - (n || 4)) + '</span>' : '');
    }

    function findSupplier(id) {
        for (var i = 0; i < st.suppliers.length; i++) if (String(st.suppliers[i].id) === String(id)) return st.suppliers[i];
        return null;
    }

    /* Small promise-based form modal (there is no prompt helper in the shell). */
    function promptModal(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            var wrap = document.createElement('div');
            wrap.className = 'modal is-open';
            var fields = '';
            for (var i = 0; i < opts.fields.length; i++) {
                var f = opts.fields[i];
                fields += '<div class="field"><label class="field__label">' + app().esc(f.label) + '</label>' +
                    '<input class="input" data-pf="' + app().esc(f.key) + '" value="' + app().esc(f.value || '') + '" placeholder="' + app().esc(f.placeholder || '') + '"></div>';
            }
            wrap.innerHTML = '<div class="modal__dialog modal__dialog--sm"><div class="modal__head"><div><div class="modal__title">' + app().esc(opts.title || 'Enter details') + '</div>' +
                (opts.sub ? '<div class="modal__sub">' + app().esc(opts.sub) + '</div>' : '') + '</div>' +
                '<button class="modal__close" type="button" data-x>' + A().icon('x', 15) + '</button></div>' +
                '<div class="modal__body">' + fields + '</div>' +
                '<div class="modal__foot"><span class="spacer"></span><button class="btn" type="button" data-cancel>Cancel</button>' +
                '<button class="btn btn--primary" type="button" data-ok>' + app().esc(opts.okText || 'Save') + '</button></div></div>';
            document.body.appendChild(wrap);
            function done(value) {
                if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
                resolve(value);
            }
            wrap.addEventListener('click', function (e) {
                if (e.target === wrap || e.target.closest('[data-x]') || e.target.closest('[data-cancel]')) done(null);
                if (e.target.closest('[data-ok]')) {
                    var out = {};
                    var inputs = wrap.querySelectorAll('[data-pf]');
                    for (var k = 0; k < inputs.length; k++) out[inputs[k].getAttribute('data-pf')] = inputs[k].value.trim();
                    done(out);
                }
            });
        });
    }

    /* ================= loading ================= */

    function load(root, ctx) {
        if (root) { st.root = root; st.ctx = ctx; }
        if (!st.loaded) st.loading = true;
        st.error = '';
        drawBody(st.root, st.ctx);
        api().request('/admin/suppliers').then(function (res) {
            st.suppliers = (res && res.data) || [];
            st.loading = false;
            st.loaded = true;
            /* Keep the shared admin cache fresh so the product editor's
               supplier picker sees a supplier added a second ago. */
            try { localStorage.setItem('trendaryo_admin_suppliers', JSON.stringify(st.suppliers)); } catch (e) { /* storage blocked */ }
            drawBody(st.root, st.ctx);
        }, function (err) {
            st.loading = false;
            st.error = (err && err.message) || 'Could not reach the server';
            drawBody(st.root, st.ctx);
        });
    }

    function loadOrders(root, ctx) {
        if (root) { st.root = root; st.ctx = ctx; }
        st.ordersLoading = true;
        st.ordersError = '';
        drawOrders();
        api().request('/admin/supplier-orders?limit=100').then(function (res) {
            st.orders = (res && res.data) || [];
            st.ordersLoading = false;
            drawOrders();
        }, function (err) {
            st.ordersLoading = false;
            st.ordersError = (err && err.message) || 'Could not load supplier orders';
            drawOrders();
        });
    }

    /* ================= actions ================= */

    function testSupplier(ctx, s, btn) {
        if (btn) btn.disabled = true;
        api().request('/admin/suppliers/' + encodeURIComponent(s.id), { method: 'POST', body: { action: 'test' } })
            .then(function (res) {
                var d = (res && res.data) || {};
                app().toast(d.message || 'Connection works', 'ok', s.name);
                load(st.root, st.ctx);
            }, function (err) {
                if (btn) btn.disabled = false;
                app().toast((err && err.message) || 'Connection test failed', 'danger', s.name);
            });
    }

    function toggleSupplier(ctx, s) {
        var next = s.status === 'active' ? 'disconnected' : 'active';
        if (next === 'disconnected') {
            app().confirm({
                title: 'Disconnect ' + s.name + '?',
                message: '<p class="t-body">It stops receiving new orders. Existing supplier orders stay and can still be tracked.</p>',
                okText: 'Disconnect', danger: true
            }).then(function (ok) { if (ok) patchSupplier(s, { status: next }, s.name + ' disconnected'); });
            return;
        }
        patchSupplier(s, { status: next }, s.name + ' reconnected');
    }

    function patchSupplier(s, patch, okMsg) {
        api().request('/admin/suppliers/' + encodeURIComponent(s.id), { method: 'PATCH', body: patch }).then(function () {
            app().toast(okMsg || 'Supplier updated', 'ok', 'Suppliers');
            load(st.root, st.ctx);
        }, function (err) {
            app().toast((err && err.message) || 'Update failed', 'danger', 'Suppliers');
        });
    }

    function deleteSupplier(ctx, s) {
        app().confirm({
            title: 'Delete ' + s.name + '?',
            message: '<p class="t-body">The supplier is removed from the registry. Suppliers with order history must be disconnected instead.</p>',
            okText: 'Delete', danger: true
        }).then(function (ok) {
            if (!ok) return;
            api().request('/admin/suppliers/' + encodeURIComponent(s.id), { method: 'DELETE' }).then(function () {
                app().toast(s.name + ' deleted', 'ok', 'Suppliers');
                load(st.root, st.ctx);
            }, function (err) {
                app().toast((err && err.message) || 'Delete failed', 'danger', 'Suppliers');
            });
        });
    }

    function syncTracking(ctx) {
        if (st.syncing) return;
        st.syncing = true;
        st.syncMsg = 'Syncing...';
        drawHeadMeta();
        api().request('/admin/supplier-sync', { method: 'POST' }).then(function (res) {
            var d = (res && res.data) || {};
            st.syncing = false;
            st.syncMsg = 'Updated ' + (d.updated || 0) + ' of ' + (d.checked || 0) + ' order(s)';
            app().toast(st.syncMsg, 'ok', 'Suppliers');
            drawHeadMeta();
            loadOrders(st.root, st.ctx);
        }, function (err) {
            st.syncing = false;
            st.syncMsg = (err && err.message) || 'Sync failed';
            app().toast(st.syncMsg, 'danger', 'Suppliers');
            drawHeadMeta();
        });
    }

    /* ================= supplier editor ================= */

    function openSupplierEditor(ctx, supplier) {
        var isNew = !supplier;
        var s = supplier || { type: 'cj', status: 'active', priority: 100, markup: 2, autoFulfill: true };
        var body =
            '<div class="field-row"><div class="field"><label class="field__label">Supplier name <span class="req">*</span></label><input class="input" id="suName" value="' + U.esc(s.name || '') + '" placeholder="e.g. CJ Dropshipping"></div>' +
            '<div class="field"><label class="field__label">Type</label><select class="select" id="suType"><option value="cj"' + (s.type === 'cj' ? ' selected' : '') + '>CJ Dropshipping (API)</option><option value="manual"' + (s.type !== 'cj' ? ' selected' : '') + '>Manual / email supplier</option></select>' +
            '<div class="field__hint">CJ suppliers can search/import via API and auto-place orders.</div></div></div>' +
            '<div class="field-row field-row--3">' +
                '<div class="field"><label class="field__label">Status</label><select class="select" id="suStatus">' +
                    ['active', 'paused', 'disconnected'].map(function (x) { return '<option value="' + x + '"' + (s.status === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select></div>' +
                '<div class="field"><label class="field__label">Routing priority</label><input class="input input--mono" id="suPriority" type="number" min="0" max="999" value="' + (s.priority != null ? s.priority : 100) + '"><div class="field__hint">Lower wins ties.</div></div>' +
                '<div class="field"><label class="field__label">Lead time (days)</label><input class="input input--mono" id="suLead" type="number" min="0" max="365" value="' + (s.leadTimeDays != null ? s.leadTimeDays : '') + '"></div>' +
            '</div>' +
            '<div class="field-row"><div class="field"><label class="field__label">Contact email</label><input class="input" id="suEmail" type="email" value="' + U.esc(s.contactEmail || '') + '"></div>' +
                '<div class="field"><label class="field__label">Phone</label><input class="input" id="suPhone" value="' + U.esc(s.phone || '') + '"></div></div>' +
            '<div class="field-row"><div class="field"><label class="field__label">Website</label><input class="input" id="suWebsite" value="' + U.esc(s.website || '') + '" placeholder="https://..."></div>' +
                '<div class="field"><label class="field__label">Warehouse country</label><input class="input input--mono" id="suCountry" maxlength="2" value="' + U.esc(s.country || '') + '" placeholder="US"></div></div>' +
            '<div class="field"><label class="field__label">Notes</label><textarea class="textarea" id="suNotes" rows="2">' + U.esc(s.notes || '') + '</textarea></div>' +

            '<hr class="divider"><div class="row row--between" style="margin-bottom:8px;"><span class="t-label">Routing</span><span class="fs-xs t-mute">Explicit product assignment beats category, which beats the store default.</span></div>' +
            '<div class="field"><label class="field__label">Categories this supplier handles</label><input class="input" id="suCats" value="' + U.esc((s.categories || []).join(', ')) + '" placeholder="audio, cameras, accessories"></div>' +
            '<div class="field"><label class="field__label">Explicitly assigned product IDs</label><input class="input input--mono" id="suProducts" value="' + U.esc((s.productIds || []).join(', ')) + '" placeholder="p1, p2"><div class="field__hint">Or pick the supplier in the product editor.</div></div>' +
            '<div class="field-row"><div class="field"><label class="field__label">Ships to (ISO codes)</label><input class="input input--mono" id="suCountries" value="' + U.esc((s.countries || []).join(', ')) + '" placeholder="US, CA"><div class="field__hint">Empty = ships everywhere.</div></div>' +
                '<div class="field"><label class="field__label">Min / max order value</label><div class="row" style="gap:8px;"><input class="input input--mono" id="suMin" type="number" min="0" value="' + (s.minOrderValue != null ? s.minOrderValue : '') + '" placeholder="min"><input class="input input--mono" id="suMax" type="number" min="0" value="' + (s.maxOrderValue != null ? s.maxOrderValue : '') + '" placeholder="max"></div></div></div>' +
            '<div class="field-row"><div class="field"><label class="field__label">Import markup x</label><input class="input input--mono" id="suMarkup" type="number" min="1" step="0.1" value="' + (s.markup || 2) + '"></div>' +
                '<div class="field" style="display:flex;flex-direction:column;justify-content:flex-end;gap:8px;"><label class="switch"><input type="checkbox" id="suAuto"' + (s.autoFulfill !== false ? ' checked' : '') + '><span class="switch__track"></span><span class="switch__text">Auto-forward paid orders</span></label>' +
                '<label class="switch"><input type="checkbox" id="suDefault"' + (s.isDefault ? ' checked' : '') + '><span class="switch__track"></span><span class="switch__text">Store default supplier</span></label></div></div>' +

            '<hr class="divider"><div class="row row--between" style="margin-bottom:8px;"><span class="t-label">Connection</span><span class="fs-xs t-mute">Keys stay server-side and are never shown again.</span></div>' +
            '<div class="field-row"><div class="field"><label class="field__label">CJ API key</label><input class="input input--mono" id="suKey" type="password" value="" placeholder="' + (s.configured ? 'configured - leave blank to keep' : 'CJUserNum@api@...') + '"></div>' +
                '<div class="field"><label class="field__label">CJ account email</label><input class="input" id="suCjEmail" type="email" value="" placeholder="optional"></div></div>' +
            '<label class="switch" style="margin-bottom:8px;"><input type="checkbox" id="suTest"' + (isNew ? ' checked' : '') + '><span class="switch__track"></span><span class="switch__text">Test the connection after saving</span></label>' +
            (s.lastTestError ? '<div class="fs-xs text-danger" style="margin-top:6px;">Last test failed: ' + U.esc(s.lastTestError) + '</div>' : '') +
            (s.lastTestOk ? '<div class="fs-xs text-ok" style="margin-top:6px;">Last test passed ' + app().ago(s.lastTestAt) + '</div>' : '');

        app().drawer.open({
            title: isNew ? 'Add supplier' : 'Edit - ' + (s.name || 'supplier'),
            sub: isNew ? 'A supplier can be connected now or later' : 'Routing, contact and connection settings',
            wide: true,
            body: body,
            foot: '<span class="spacer"></span><button class="btn" type="button" data-dc>Cancel</button>' +
                '<button class="btn btn--primary" type="button" data-save>' + A().icon('save', 13) + (isNew ? 'Add supplier' : 'Save supplier') + '</button>',
            onMount: function (root2) {
                var q = function (sel) { return root2.querySelector(sel); };
                q('[data-dc]').addEventListener('click', function () { app().drawer.close(); });
                q('[data-save]').addEventListener('click', function () {
                    var name = q('#suName').value.trim();
                    if (!name) { app().toast('Give the supplier a name', 'warn', 'Suppliers'); q('#suName').focus(); return; }
                    var payload = {
                        name: name,
                        type: q('#suType').value,
                        status: q('#suStatus').value,
                        priority: parseInt(q('#suPriority').value, 10),
                        leadTimeDays: q('#suLead').value === '' ? null : parseInt(q('#suLead').value, 10),
                        contactEmail: q('#suEmail').value.trim(),
                        phone: q('#suPhone').value.trim(),
                        website: q('#suWebsite').value.trim(),
                        country: q('#suCountry').value.trim(),
                        notes: q('#suNotes').value.trim(),
                        categories: q('#suCats').value.split(',').map(function (x) { return x.trim(); }).filter(Boolean),
                        productIds: q('#suProducts').value.split(',').map(function (x) { return x.trim(); }).filter(Boolean),
                        countries: q('#suCountries').value.split(',').map(function (x) { return x.trim(); }).filter(Boolean),
                        minOrderValue: q('#suMin').value === '' ? null : parseFloat(q('#suMin').value),
                        maxOrderValue: q('#suMax').value === '' ? null : parseFloat(q('#suMax').value),
                        markup: parseFloat(q('#suMarkup').value) || 2,
                        autoFulfill: q('#suAuto').checked,
                        isDefault: q('#suDefault').checked
                    };
                    var key = q('#suKey').value.trim();
                    var cjEmail = q('#suCjEmail').value.trim();
                    if (key) payload.apiKey = key;
                    if (cjEmail) payload.email = cjEmail;
                    var btn = this;
                    btn.disabled = true;
                    var req = isNew
                        ? api().request('/admin/suppliers', { method: 'POST', body: payload })
                        : api().request('/admin/suppliers/' + encodeURIComponent(s.id), { method: 'PATCH', body: payload });
                    req.then(function (res) {
                        var saved = (res && res.data) || {};
                        app().toast(name + (isNew ? ' added' : ' saved'), 'ok', 'Suppliers');
                        app().drawer.close();
                        load(st.root, st.ctx);
                        if (q && saved.id && root2.querySelector('#suTest') && root2.querySelector('#suTest').checked && saved.type === 'cj') {
                            api().request('/admin/suppliers/' + encodeURIComponent(saved.id), { method: 'POST', body: { action: 'test' } }).then(function (t) {
                                app().toast(((t && t.data) || {}).message || 'Connection works', 'ok', name);
                            }, function (err) {
                                app().toast((err && err.message) || 'Connection test failed', 'danger', name);
                            });
                        }
                    }, function (err) {
                        btn.disabled = false;
                        app().toast((err && err.message) || 'Save failed', 'danger', 'Suppliers');
                    });
                });
            }
        });
    }

    /* ================= import from a supplier ================= */

    function openImport(ctx, supplier) {
        if (supplier.type !== 'cj') {
            app().toast('This supplier is manual - add its products from the Products editor', 'warn', 'Suppliers');
            return;
        }
        var results = [];
        var searching = false;
        var importing = {};
        app().drawer.open({
            title: 'Import from ' + supplier.name,
            sub: 'Search the supplier catalogue and pull items into the store',
            wide: true,
            body: '<div class="toolbar"><div class="search">' + A().icon('search', 14) +
                '<input id="imQ" type="text" placeholder="Search the supplier catalogue..."></div>' +
                '<button class="btn btn--sm" id="imSearch" type="button">Search</button>' +
                '<span class="fs-xs t-mute" style="align-self:center;">Markup x' + (supplier.markup || 2) + '</span></div>' +
                '<div id="imResults" style="margin-top:12px;"><div class="bl-empty">Search above to see the supplier catalogue.</div></div>',
            foot: '<span class="spacer"></span><button class="btn" type="button" data-dc>Close</button>',
            onMount: function (root2) {
                var q = function (sel) { return root2.querySelector(sel); };
                q('[data-dc]').addEventListener('click', function () { app().drawer.close(); });

                function drawResults() {
                    var el = q('#imResults');
                    if (searching) { el.innerHTML = '<div class="empty"><span class="spinner"></span><p style="margin-top:10px;">Searching ' + app().esc(supplier.name) + '...</p></div>'; return; }
                    if (!results.length) { el.innerHTML = '<div class="bl-empty">No results yet.</div>'; return; }
                    var h = '<div class="table-wrap"><table class="table table--compact"><thead><tr><th></th><th>Product</th><th class="num">Supplier price</th><th class="num">Your price</th><th></th></tr></thead><tbody>';
                    for (var i = 0; i < results.length; i++) {
                        var p = results[i];
                        var yours = Math.round((p.price || 0) * (supplier.markup || 2) * 100) / 100;
                        h += '<tr><td>' + (p.image ? '<img src="' + U.esc(p.image) + '" style="width:40px;height:40px;object-fit:cover;border-radius:6px;" alt="">' : '') + '</td>' +
                            '<td><div class="table__primary">' + U.esc(p.name || '') + '</div><div class="table__secondary">' + U.esc(p.pid || '') + (p.category ? ' - ' + U.esc(p.category) : '') + '</div></td>' +
                            '<td class="num">' + U.money(p.price || 0) + '</td><td class="num fw-600">' + U.money(yours) + '</td>' +
                            '<td><button class="btn btn--primary btn--sm" data-imp="' + i + '" type="button"' + (importing[p.pid] ? ' disabled' : '') + '>' +
                            (importing[p.pid] ? '<span class="spinner"></span>' : 'Import') + '</button></td></tr>';
                    }
                    el.innerHTML = h + '</tbody></table></div>';
                }

                function doSearch() {
                    var term = q('#imQ').value.trim();
                    if (!term) return;
                    searching = true;
                    drawResults();
                    api().request('/admin/supplier-products?q=' + encodeURIComponent(term) + '&supplierId=' + encodeURIComponent(supplier.id)).then(function (res) {
                        searching = false;
                        results = ((res && res.data) || {}).products || [];
                        drawResults();
                    }, function (err) {
                        searching = false;
                        results = [];
                        q('#imResults').innerHTML = '<div class="empty"><div class="empty__icon">' + A().icon('alert', 18) + '</div><p>' + U.esc((err && err.message) || 'Search failed') + '</p></div>';
                    });
                }

                q('#imSearch').addEventListener('click', doSearch);
                q('#imQ').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

                root2.addEventListener('click', function (e) {
                    var t = e.target.closest('[data-imp]');
                    if (!t) return;
                    var p = results[parseInt(t.getAttribute('data-imp'), 10)];
                    if (!p || importing[p.pid]) return;
                    importing[p.pid] = true;
                    drawResults();
                    api().request('/admin/supplier-products', {
                        method: 'POST',
                        body: { supplierId: supplier.id, pid: p.pid, name: p.name, image: p.image, price: p.price, vid: p.vid, category: p.category, markup: supplier.markup }
                    }).then(function () {
                        delete importing[p.pid];
                        app().toast('Imported: ' + p.name, 'ok', 'Suppliers');
                        drawResults();
                        if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.reloadProducts) window.TrendaryoAdminSync.reloadProducts();
                        load(st.root, st.ctx);
                    }, function (err) {
                        delete importing[p.pid];
                        drawResults();
                        app().toast((err && err.message) || 'Import failed', 'danger', 'Suppliers');
                    });
                });
            }
        });
    }

    /* ================= supplier orders ================= */

    function orderAction(ctx, so, action) {
        if (action === 'mark-shipped') {
            promptModal({
                title: 'Mark ' + (so.orderNumber || so.orderId) + ' shipped',
                sub: 'The tracking number is mirrored to the customer order.',
                fields: [
                    { key: 'trackingNumber', label: 'Tracking number', placeholder: 'e.g. 1Z999...' },
                    { key: 'carrier', label: 'Carrier', placeholder: 'e.g. UPS' }
                ],
                okText: 'Mark shipped'
            }).then(function (v) {
                if (!v) return;
                if (!v.trackingNumber) { app().toast('Tracking number is required', 'warn', 'Suppliers'); return; }
                patchSupplierOrder(so, { action: action, trackingNumber: v.trackingNumber, carrier: v.carrier });
            });
            return;
        }
        if (action === 'cancel') {
            app().confirm({ title: 'Cancel this supplier order?', message: '<p class="t-body">The record is cancelled - the supplier itself is not contacted.</p>', okText: 'Cancel it', danger: true })
                .then(function (ok) { if (ok) patchSupplierOrder(so, { action: action }); });
            return;
        }
        patchSupplierOrder(so, { action: action });
    }

    function patchSupplierOrder(so, body) {
        body.id = so.id;
        api().request('/admin/supplier-orders', { method: 'PATCH', body: body }).then(function (res) {
            var d = (res && res.data) || {};
            app().toast(d.status ? 'Supplier order ' + d.status : 'Supplier order updated', 'ok', 'Suppliers');
            loadOrders(st.root, st.ctx);
            load(st.root, st.ctx);
        }, function (err) {
            app().toast((err && err.message) || 'Action failed', 'danger', 'Suppliers');
        });
    }

    /* ================= SLA ================= */

    var sla = { loading: false, data: null, err: '' };

    function loadSla(root) {
        sla.loading = true;
        sla.err = '';
        drawSla(root);
        api().request('/admin/supplier-sla').then(function (res) {
            sla.loading = false;
            sla.data = (res && res.data) || null;
            drawSla(root);
        }, function (err) {
            sla.loading = false;
            sla.err = (err && err.message) || 'Could not load the SLA report';
            drawSla(root);
        });
    }

    function pct(v) { return v == null ? '-' : v + '%'; }
    function day(v) { return v == null ? '-' : v + 'd'; }

    function drawSla(root) {
        var el = root && root.querySelector('#slaBody');
        if (!el) return;
        if (sla.loading) { el.innerHTML = '<div class="t-dim" style="padding:14px;">Loading SLA report...</div>'; return; }
        if (sla.err) { el.innerHTML = '<div style="padding:14px;color:var(--danger,#f66);">' + U.esc(sla.err) + '</div>'; return; }
        if (!sla.data) { el.innerHTML = '<div class="t-dim" style="padding:14px;">No report yet.</div>'; return; }
        var d = sla.data, t = d.totals || {};
        var h = '<div class="row row--wrap" style="gap:8px;margin-bottom:12px;">' +
            '<span class="badge ' + (t.onTimePct == null ? 'badge--neutral' : (t.onTimePct >= 90 ? 'badge--ok' : (t.onTimePct >= 70 ? 'badge--warn' : 'badge--danger'))) + '">on time ' + pct(t.onTimePct) + '</span>' +
            '<span class="badge badge--neutral">avg ship ' + day(t.avgShipDays) + '</span>' +
            '<span class="badge ' + (t.openBreaches ? 'badge--danger' : 'badge--ok') + '">' + (t.openBreaches || 0) + ' breached</span>' +
            '<span class="badge badge--neutral">lead ' + day(d.defaultLeadDays) + '</span>' +
            '<span class="fs-xs t-mute" style="align-self:center;">' + (t.submitted || 0) + ' forwarded - checked ' + (d.checkedAt ? app().ago(d.checkedAt) : 'just now') + '</span></div>';

        var sups = d.suppliers || [];
        h += '<div class="table-wrap"><table class="table table--compact"><thead><tr><th>Supplier</th><th class="num">Forwarded</th><th class="num">Shipped</th><th class="num">On time</th><th class="num">Avg ship</th><th class="num">Open breaches</th></tr></thead><tbody>';
        if (!sups.length) {
            h += '<tr><td colspan="6" class="t-dim" style="padding:12px;">No forwarded orders yet - nothing to score.</td></tr>';
        }
        for (var i = 0; i < sups.length; i++) {
            var s = sups[i];
            var p = s.onTimePct;
            var named = findSupplier(s.supplierId);
            h += '<tr><td class="fw-600">' + U.esc(s.supplierId === 'unassigned' ? 'Unassigned' : (named ? named.name : String(s.supplierId))) + '</td>' +
                '<td class="num">' + s.submitted + '</td>' +
                '<td class="num">' + s.shipped + '</td>' +
                '<td class="num">' + (p == null ? '-' : '<span class="badge ' + (p >= 90 ? 'badge--ok' : (p >= 70 ? 'badge--warn' : 'badge--danger')) + '">' + p + '%</span>') + '</td>' +
                '<td class="num">' + day(s.avgShipDays) + '</td>' +
                '<td class="num">' + (s.openBreaches ? '<span class="badge badge--danger">' + s.openBreaches + '</span>' : '0') + '</td></tr>';
        }
        h += '</tbody></table></div>';

        var br = d.openBreaches || [];
        if (br.length) {
            h += '<div class="t-label" style="margin:16px 0 6px;">Breached now</div>' +
                '<div class="table-wrap"><table class="table table--compact"><thead><tr><th>Order</th><th>Status</th><th class="num">Days over</th><th>Deadline</th></tr></thead><tbody>';
            for (var j = 0; j < br.length; j++) {
                var b = br[j];
                h += '<tr><td class="mono-id">' + U.esc(b.orderNumber) + '</td>' +
                    '<td>' + U.statusBadge(b.status) + '</td>' +
                    '<td class="num"><span class="badge badge--danger">' + b.daysOver + 'd over</span></td>' +
                    '<td class="fs-sm t-mute">' + U.esc(b.deadline || '-') + '</td></tr>';
            }
            h += '</tbody></table></div>';
        }
        h += '<div class="fs-xs t-mute" style="margin-top:10px;">Lead time precedence: product lead time, then the supplier-sla-watch rule, then Settings → supplier lead.</div>';
        el.innerHTML = h;
    }

    /* ================= rendering ================= */

    function drawHeadMeta() {
        var el = st.root && st.root.querySelector('#supSyncMsg');
        if (el) el.textContent = st.syncMsg || '';
        var btn = st.root && st.root.querySelector('#supSync');
        if (btn) {
            btn.disabled = st.syncing;
            btn.innerHTML = st.syncing ? '<span class="spinner"></span>Syncing...' : A().icon('refresh', 13) + 'Sync tracking';
        }
    }

    function drawBody(root, ctx) {
        var el = root && root.querySelector('#supBody');
        if (!el) return;

        if (st.loading && !st.loaded) {
            el.innerHTML = '<div class="empty"><span class="spinner"></span><p style="margin-top:12px;">Loading suppliers...</p></div>';
            return;
        }
        if (st.error) {
            el.innerHTML = '<div class="empty"><div class="empty__icon">' + A().icon('alert', 20) + '</div>' +
                '<h3>Suppliers unavailable</h3><p>' + U.esc(st.error) + '</p>' +
                '<button class="btn btn--sm" id="supRetry" type="button" style="margin-top:12px;">Retry</button></div>';
            var retry = el.querySelector('#supRetry');
            if (retry) retry.addEventListener('click', function () { load(root, ctx); });
            return;
        }

        var active = st.suppliers.filter(function (s) { return s.status === 'active'; });
        var configured = st.suppliers.filter(function (s) { return s.configured; });
        var assigned = 0;
        for (var i = 0; i < st.suppliers.length; i++) assigned += ((st.suppliers[i].stats || {}).products || 0);

        var h = '<div class="grid grid--4" style="margin-bottom:16px;">' +
            U.kpi('truck', 'stat__icon--accent', 'Active suppliers', String(active.length) + ' / ' + st.suppliers.length, 'paused suppliers never receive orders') +
            U.kpi('key', '', 'Connected', String(configured.length), 'with API credentials on file') +
            U.kpi('package', '', 'Products assigned', String(assigned), 'routed by their supplier') +
            U.kpi('receipt', '', 'Supplier orders', String(st.orders.length), st.ordersLoading ? 'loading...' : 'latest 100 records') +
        '</div>';

        h += '<div class="panel" style="margin-bottom:16px;"><div class="panel__head"><div><div class="panel__title">Supplier registry</div>' +
            '<div class="panel__subtitle">Connect accounts, set routing and manage the catalogue each supplier owns</div></div></div>' +
            '<div class="cards-wrap" id="supList"></div></div>';

        h += '<div class="panel" style="margin-bottom:16px;"><div class="panel__head"><div><div class="panel__title">Supplier orders</div>' +
            '<div class="panel__subtitle">Every routed line, with forwarding, tracking and retry</div></div>' +
            '<div class="panel__actions"><button class="btn btn--sm" id="supOrdersReload" type="button">' + A().icon('refresh', 13) + 'Refresh</button></div></div>' +
            '<div class="panel__body panel__body--flush" id="supOrders"></div></div>';

        h += '<div class="panel"><div class="panel__head"><div><div class="panel__title">Supplier SLA</div>' +
            '<div class="panel__subtitle">Lead-time performance across forwarded orders</div></div>' +
            '<div class="panel__actions"><button class="btn btn--sm" id="slaReload" type="button">' + A().icon('refresh', 13) + 'Refresh</button></div></div>' +
            '<div class="panel__body" id="slaBody"></div></div>';

        el.innerHTML = h;

        el.querySelector('#supOrdersReload').addEventListener('click', function () { loadOrders(root, ctx); });
        el.querySelector('#slaReload').addEventListener('click', function () { loadSla(root); });

        drawSupplierList(root, ctx);
        drawOrders();
        drawSla(root);
    }

    function drawSupplierList(root, ctx) {
        var el = root.querySelector('#supList');
        if (!el) return;
        if (!st.suppliers.length) {
            el.innerHTML = U.empty('truck', 'No suppliers yet', 'Add your first supplier - connect a CJ account or record a manual supplier you order from.');
            return;
        }
        var h = '<div class="cards">';
        for (var i = 0; i < st.suppliers.length; i++) {
            var s = st.suppliers[i];
            var stats = s.stats || {};
            var initials = String(s.name || '?').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase() || 'SP';
            var meta = [];
            if ((s.categories || []).length) meta.push('categories: ' + shortList(s.categories, 4));
            if ((s.countries || []).length) meta.push('ships to ' + shortList(s.countries, 6));
            h += '<div class="card-row" data-supplier="' + U.esc(s.id) + '">' +
                '<div class="card-row__main">' +
                    '<div class="card-row__topline">' +
                        '<div class="card-row__identity"><span class="avatar avatar--accent">' + U.esc(initials) + '</span>' +
                            '<div class="card-row__title"><div class="table__primary t-truncate">' + U.esc(s.name) + ' ' + typeBadge(s) + ' ' + statusBadge(s.status) +
                            (s.isDefault ? ' <span class="badge badge--accent">default</span>' : '') + '</div>' +
                            '<div class="table__secondary">' + (s.contactEmail ? U.esc(s.contactEmail) + ' - ' : '') +
                            'priority ' + s.priority + (s.leadTimeDays != null ? ' - ' + s.leadTimeDays + 'd lead' : '') +
                            ' - markup x' + s.markup + (s.configured ? ' - connected' : ' - not connected') + '</div></div></div>' +
                        '<div class="card-row__side"><div class="card-row__actions">' +
                            '<button class="icon-btn" data-sact="test" data-id="' + U.esc(s.id) + '" type="button" title="Test connection">' + A().icon('wifi', 14) + '</button>' +
                            '<button class="icon-btn" data-sact="import" data-id="' + U.esc(s.id) + '" type="button" title="Import from this supplier"' + (s.type !== 'cj' ? ' disabled' : '') + '>' + A().icon('download', 14) + '</button>' +
                            '<button class="icon-btn" data-sact="edit" data-id="' + U.esc(s.id) + '" type="button" title="Edit">' + A().icon('pencil', 14) + '</button>' +
                            '<button class="icon-btn" data-sact="toggle" data-id="' + U.esc(s.id) + '" type="button" title="' + (s.status === 'active' ? 'Disconnect' : 'Connect') + '">' + A().icon('power', 14) + '</button>' +
                            '<button class="icon-btn" data-sact="delete" data-id="' + U.esc(s.id) + '" type="button" title="Delete">' + A().icon('trash', 14) + '</button>' +
                        '</div></div>' +
                    '</div>' +
                    '<div class="card-row__meta">' +
                        '<span class="badge badge--neutral">' + (stats.products || 0) + ' products</span>' +
                        '<span class="badge badge--neutral">' + (stats.orders || 0) + ' supplier orders</span>' +
                        (stats.pending ? '<span class="badge badge--warn">' + stats.pending + ' open</span>' : '<span class="badge badge--ok">nothing open</span>') +
                        (s.autoFulfill ? '<span class="badge badge--info">auto-forward</span>' : '<span class="badge badge--neutral">manual forward</span>') +
                        (meta.length ? '<span class="fs-xs t-mute">' + meta.join(' - ') + '</span>' : '<span class="fs-xs t-mute">no routing rules - matches only explicit product assignment</span>') +
                    '</div>' +
                '</div></div>';
        }
        el.innerHTML = h + '</div>';

        el.addEventListener('click', function (e) {
            var t = e.target.closest('[data-sact]');
            if (!t) return;
            var s = findSupplier(t.getAttribute('data-id'));
            if (!s) return;
            var act = t.getAttribute('data-sact');
            if (act === 'edit') openSupplierEditor(ctx, s);
            else if (act === 'test') testSupplier(ctx, s, t);
            else if (act === 'toggle') toggleSupplier(ctx, s);
            else if (act === 'delete') deleteSupplier(ctx, s);
            else if (act === 'import') openImport(ctx, s);
        });
    }

    function drawOrders() {
        var el = st.root && st.root.querySelector('#supOrders');
        if (!el) return;
        if (st.ordersLoading) { el.innerHTML = '<div class="empty"><span class="spinner"></span><p style="margin-top:10px;">Loading supplier orders...</p></div>'; return; }
        if (st.ordersError) { el.innerHTML = '<div class="empty"><div class="empty__icon">' + A().icon('alert', 20) + '</div><p>' + U.esc(st.ordersError) + '</p></div>'; return; }
        if (!st.orders.length) { el.innerHTML = U.empty('receipt', 'No supplier orders yet', 'When an order is routed to a supplier it appears here - automatically for CJ, or pending for manual forwarding.'); return; }

        var h = '<div class="table-wrap"><table class="table table--compact"><thead><tr>' +
            '<th>Order</th><th>Supplier</th><th>Items</th><th>Status</th><th>Tracking</th><th class="num">Created</th><th style="text-align:right;">Actions</th></tr></thead><tbody>';
        for (var i = 0; i < st.orders.length; i++) {
            var so = st.orders[i];
            var items = (so.items || []).length;
            var actions = '';
            if (so.status === 'pending') {
                actions += so.supplierType === 'cj'
                    ? '<button class="btn btn--sm" data-oact="retry" data-oid="' + U.esc(so.id) + '" type="button">Submit</button>'
                    : '<button class="btn btn--sm" data-oact="forward" data-oid="' + U.esc(so.id) + '" type="button">Forward by email</button>';
            }
            if (so.status === 'failed') actions += '<button class="btn btn--sm" data-oact="retry" data-oid="' + U.esc(so.id) + '" type="button">Retry</button>';
            if (so.status === 'submitted') actions += '<button class="btn btn--sm" data-oact="mark-shipped" data-oid="' + U.esc(so.id) + '" type="button">Mark shipped</button>';
            if (['pending', 'submitted', 'failed'].indexOf(so.status) >= 0) actions += '<button class="btn btn--sm" data-oact="cancel" data-oid="' + U.esc(so.id) + '" type="button">Cancel</button>';
            h += '<tr><td><div class="table__primary">' + U.esc(so.orderNumber || so.orderId) + '</div><div class="table__secondary">' + U.esc(so.id) + '</div></td>' +
                '<td class="fs-sm">' + U.esc(so.supplierName || so.supplierId) + '</td>' +
                '<td class="num">' + items + '</td>' +
                '<td>' + orderStatusBadge(so.status) + (so.error ? ' <span class="fs-xs text-danger" title="' + U.esc(so.error) + '">error</span>' : '') + '</td>' +
                '<td class="fs-sm t-mute">' + (so.trackingNumber ? U.esc(so.trackingNumber) + (so.trackingCarrier ? ' (' + U.esc(so.trackingCarrier) + ')' : '') : '-') + '</td>' +
                '<td class="num fs-sm t-mute">' + app().ago(so.createdAt) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + actions + '</td></tr>';
        }
        el.innerHTML = h + '</tbody></table></div>';

        /* The container survives redraws - bind once or every redraw stacks
           another handler and one click runs the action N times. */
        if (!el.getAttribute('data-bound')) {
            el.setAttribute('data-bound', '1');
            el.addEventListener('click', function (e) {
                var t = e.target.closest('[data-oact]');
                if (!t) return;
                var id = t.getAttribute('data-oid');
                var so = null;
                for (var k = 0; k < st.orders.length; k++) if (String(st.orders[k].id) === String(id)) so = st.orders[k];
                if (so) orderAction(st.ctx, so, t.getAttribute('data-oact'));
            });
        }
    }

    /* ================= view ================= */

    V.suppliers = {
        title: 'Suppliers',
        icon: 'truck',
        sub: 'Multi-supplier registry - routing, CJ accounts, imports, forwarding and SLA',
        render: function (root, ctx) {
            st.root = root;
            st.ctx = ctx;
            root.innerHTML = U.head('Suppliers', 'Connect suppliers, route every order to the right one and track fulfilment',
                '<span class="fs-xs t-mute" id="supSyncMsg" style="align-self:center;margin-right:8px;"></span>' +
                '<button class="btn btn--sm" id="supSync" type="button">' + A().icon('refresh', 13) + 'Sync tracking</button>' +
                '<button class="btn btn--primary btn--sm" id="supAdd" type="button">' + A().icon('plus', 13) + 'Add supplier</button>') +
                '<div id="supBody"></div>';

            root.querySelector('#supAdd').addEventListener('click', function () { openSupplierEditor(ctx, null); });
            root.querySelector('#supSync').addEventListener('click', function () { syncTracking(ctx); });

            /* Always refetch on visit - the registry changes from other tabs. */
            load(root, ctx);
            loadOrders(root, ctx);
            loadSla(root);
        }
    };
})();
