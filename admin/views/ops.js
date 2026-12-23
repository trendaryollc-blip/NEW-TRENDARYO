/**
 * TRENDARYO ADMIN - Operations views (Orders + Customers)
 * Orders ride the same ledger the storefront checkout writes to.
 * The board supports drag-and-drop between fulfilment stages.
 */
(function () {
    'use strict';

    var V = window.TrendaryoAdminViews;
    var U = V.util;

    function app() { return window.TrendaryoAdminApp; }
    function A() { return window.TrendaryoAdmin; }

    var stO = { q: '', status: '', sort: 'new', mode: 'table' };

    function nextStage(S, s) {
        var i = S.STATUS_FLOW.indexOf(s);
        return (i >= 0 && i < S.STATUS_FLOW.length - 1) ? S.STATUS_FLOW[i + 1] : null;
    }

    /* The server owns the state machine (F1). When the hydrator handed us the
       allowed list we honour it; offline/demo orders fall back to the flow. */
    function allowedNext(S, o) {
        var nx = nextStage(S, o.status);
        if (!Array.isArray(o.allowedTransitions)) return nx;
        return nx && o.allowedTransitions.indexOf(nx) >= 0 ? nx : null;
    }

    function canMove(o, target) {
        if (!Array.isArray(o.allowedTransitions)) return true;
        return o.allowedTransitions.indexOf(target) >= 0;
    }

    function moveOrder(S, App, o, target) {
        if (!o || !target || o.status === target) return false;
        if (!canMove(o, target)) {
            App.toast(o.id + ' cannot move to ' + target + ' from ' + o.status, 'danger', 'Orders');
            return false;
        }
        S.setOrderStatus(o.id, target);
        return true;
    }

    function flagBadges(o) {
        var h = '';
        if (o.riskLevel === 'review' || o.riskLevel === 'disputed') {
            h += '<span class="badge badge--danger" title="Risk hold - fulfilment blocked">risk</span> ';
        }
        if (o.slaBreached) {
            h += '<span class="badge badge--warn" title="Supplier SLA breached">SLA</span> ';
        }
        if (o.needsAttention) {
            h += '<span class="badge badge--accent" title="' + U.esc(o.attentionReason || 'Needs attention') + '">!</span>';
        }
        return h;
    }

    /* ================================================================
       ORDERS
       ================================================================ */
    /* Deep-link hook: other views (dashboard tiles) preselect a filter
       before navigating to #/orders. */
    window.TrendaryoOrdersView = {
        filter: function (v) { stO.status = v || ''; }
    };

    V.orders = {
        title: 'Orders',
        icon: 'receipt',
        sub: 'The fulfilment board - state-machine moves, risk holds and SLA flags',
        render: function (root, ctx) {
            var S = ctx.S, App = ctx.App;
            var k = S.orderKpis();

            var chipDefs = [
                ['', 'All'], ['pending', 'Pending'], ['confirmed', 'Confirmed'], ['processing', 'Processing'],
                ['packed', 'Packed'], ['shipped', 'Shipped'], ['delivered', 'Delivered'],
                ['cancelled', 'Cancelled'], ['refunded', 'Refunded'],
                ['held', 'Risk hold'], ['attention', 'Needs attention']
            ];
            var chipHtml = '';
            for (var ch = 0; ch < chipDefs.length; ch++) {
                chipHtml += '<button class="chip' + (stO.status === chipDefs[ch][0] ? ' is-active' : '') + '" data-st="' + chipDefs[ch][0] + '">' + chipDefs[ch][1] + '</button>';
            }

            root.innerHTML = U.head('Orders', k.total + ' orders on the ledger - ' + k.open + ' open right now',
                '<button class="btn btn--sm" id="orExport" type="button">' + A().icon('download', 13) + 'Export CSV</button>') +

            '<div class="grid grid--5" id="orKpis" style="margin-bottom:16px;">' + kpiHtml(k) + '</div>' +

            '<div class="panel"><div class="toolbar">' +
                '<div class="search">' + A().icon('search', 14) + '<input id="orQ" type="text" placeholder="Search order id, order number, customer or email..."></div>' +
                '<div class="chip-row" id="orStatus">' + chipHtml + '</div>' +
                '<span class="spacer"></span>' +
                '<div class="subtabs"><button type="button" data-mode="table" class="is-active">Table</button><button type="button" data-mode="board">Board</button></div>' +
            '</div>' +
            '<div id="orBulk" class="bulk-bar" style="display:none;"><span class="bulk-bar__count" id="orBulkN"></span><span class="t-dim">selected</span><span class="spacer"></span>' +
                '<button class="btn btn--primary btn--sm" id="orBulkAdvance" type="button">Advance stage</button>' +
                '<button class="btn btn--danger btn--sm" id="orBulkCancel" type="button">Cancel</button></div>' +
            '<div id="orBody"></div></div>';

            var q = root.querySelector('#orQ');
            q.addEventListener('input', App.debounce(function () { stO.q = q.value; draw(root, ctx); }, 220));
            var chips = root.querySelectorAll('#orStatus .chip');
            for (var ci = 0; ci < chips.length; ci++) {
                chips[ci].addEventListener('click', function () {
                    var all = root.querySelectorAll('#orStatus .chip');
                    for (var x = 0; x < all.length; x++) all[x].classList.remove('is-active');
                    this.classList.add('is-active');
                    stO.status = this.getAttribute('data-st');
                    draw(root, ctx);
                });
            }
            var modes = root.querySelectorAll('[data-mode]');
            for (var mi = 0; mi < modes.length; mi++) {
                modes[mi].addEventListener('click', function () {
                    var all = root.querySelectorAll('[data-mode]');
                    for (var x = 0; x < all.length; x++) all[x].classList.remove('is-active');
                    this.classList.add('is-active');
                    stO.mode = this.getAttribute('data-mode');
                    draw(root, ctx);
                });
            }

            root.querySelector('#orExport').addEventListener('click', function () {
                var rows = [];
                var orders = S.orders();
                for (var i = 0; i < orders.length; i++) {
                    var o = orders[i];
                    rows.push({ id: o.id, date: (o.date || '').slice(0, 10), status: o.status, customer: (o.shipping && o.shipping.name) || '', city: (o.shipping && o.shipping.city) || '', country: (o.shipping && o.shipping.country) || '', items: (o.items || []).length, total: o.total });
                }
                if (rows.length) App.csv(rows, 'trendaryo-orders');
                else App.toast('No orders to export yet', 'warn');
            });

            root.querySelector('#orBulkAdvance').addEventListener('click', function () {
                var ids = bulkSel(root);
                if (!ids.length) return;
                var n = 0, skipped = 0, blocked = 0, i;
                for (i = 0; i < ids.length; i++) {
                    var o = S.order(ids[i]);
                    var nx = o ? allowedNext(S, o) : null;
                    if (!nx) { skipped++; continue; }
                    if (moveOrder(S, App, o, nx)) n++; else blocked++;
                }
                App.toast(n + ' order(s) advanced' + (skipped ? ' - ' + skipped + ' at their final stage' : '') + (blocked ? ' - ' + blocked + ' refused by the state machine' : ''), blocked ? 'warn' : 'ok', 'Orders');
                draw(root, ctx);
                app().badges();
            });
            root.querySelector('#orBulkCancel').addEventListener('click', function () {
                var ids = bulkSel(root);
                if (!ids.length) return;
                App.confirm({ title: 'Cancel ' + ids.length + ' order(s)?', message: '<p class="t-body">Cancelled orders leave the revenue totals immediately. Refunds are handled per your payment processor.</p>', okText: 'Cancel orders', danger: true }).then(function (ok) {
                    if (!ok) return;
                    var n = 0, blocked = 0, i;
                    for (i = 0; i < ids.length; i++) {
                        var o = S.order(ids[i]);
                        if (o && moveOrder(S, App, o, 'cancelled')) n++; else blocked++;
                    }
                    App.toast(n + ' order(s) cancelled' + (blocked ? ' - ' + blocked + ' refused by the state machine' : ''), blocked ? 'warn' : 'ok', 'Orders');
                    draw(root, ctx);
                    app().badges();
                });
            });

            draw(root, ctx);
        }
    };

    /* The KPI strip lives outside the list body, so list mutations used to
       leave the headline numbers stale. draw() re-renders it from live data. */
    function kpiHtml(k) {
        return U.kpi('dollar', 'stat__icon--accent', 'Revenue on record', U.money(k.revenue), 'cancellations excluded') +
            U.kpi('truck', 'stat__icon--warn', 'Open', String(k.open), 'in the pipeline') +
            U.kpi('activity', k.stuck.length ? 'stat__icon--danger' : 'stat__icon--ok', 'Stuck 3+ days', String(k.stuck.length), 'processing with no movement') +
            U.kpi('check', 'stat__icon--ok', 'Delivered', String(k.byStatus.delivered || 0), 'completed') +
            U.kpi('package', '', 'Units', String(k.units), 'items across all orders');
    }

    function filteredOrders(S) {
        var list = S.orders();
        var out = [], i;
        var q = stO.q.trim().toLowerCase();
        for (i = 0; i < list.length; i++) {
            var o = list[i];
            var hay = String(o.id) + ' ' + String(o.orderNumber || '') + ' ' +
                (((o.shipping || {}).name) || '') + ' ' + (((o.shipping || {}).email) || '');
            if (q && hay.toLowerCase().indexOf(q) < 0) continue;
            /* Pseudo filters: risk holds (F6) and attention/SLA flags (F9). */
            if (stO.status === 'held') {
                if (!(o.riskLevel === 'review' || o.riskLevel === 'disputed')) continue;
            } else if (stO.status === 'attention') {
                if (!(o.needsAttention || o.slaBreached)) continue;
            } else if (stO.status && o.status !== stO.status) continue;
            out.push(o);
        }
        if (stO.sort === 'new') out.sort(function (a, b) { return new Date(b.date) - new Date(a.date); });
        else if (stO.sort === 'old') out.sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
        else if (stO.sort === 'high') out.sort(function (a, b) { return (b.total || 0) - (a.total || 0); });
        return out;
    }

    function bulkSel(root) {
        var boxes = root.querySelectorAll('[data-osel]');
        var ids = [];
        for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) ids.push(boxes[i].getAttribute('data-osel'));
        return ids;
    }

    function updateBulk(root, ctx) {
        var n = bulkSel(root).length;
        var bar = root.querySelector('#orBulk');
        if (!bar) return;
        bar.style.display = n ? 'flex' : 'none';
        root.querySelector('#orBulkN').textContent = n;
    }

    function draw(root, ctx) {
        var S = ctx.S, App = ctx.App;
        var body = App.fresh(root.querySelector('#orBody'));
        var list = filteredOrders(S);
        var kpiEl = root.querySelector('#orKpis');
        if (kpiEl) kpiEl.innerHTML = kpiHtml(S.orderKpis());

        if (stO.mode === 'board') {
            var stages = ['pending', 'confirmed', 'processing', 'packed', 'shipped', 'delivered', 'cancelled', 'refunded'];
            var bh = '<div class="kanban" style="padding:16px;">';
            for (var si = 0; si < stages.length; si++) {
                var stage = stages[si];
                var colOrders = [];
                for (var oi = 0; oi < list.length; oi++) if (list[oi].status === stage) colOrders.push(list[oi]);
                bh += '<div class="kanban__col" data-stage="' + stage + '"><div class="kanban__head">' + stage + '<span class="kanban__count">' + colOrders.length + '</span></div><div class="kanban__list">';
                for (var ci = 0; ci < colOrders.length; ci++) {
                    var co = colOrders[ci];
                    bh += '<div class="kanban__card" draggable="true" data-oid="' + U.esc(co.id) + '"><div class="mono-id fs-xs">' + U.esc(co.orderNumber || co.id) + '</div>' +
                        '<div class="fs-sm fw-600 mt-1 t-truncate">' + U.esc((co.shipping && co.shipping.name) || 'Guest') + '</div>' +
                        '<div class="row row--between mt-1"><span class="fs-xs t-mute">' + App.ago(co.date) + '</span><span class="fs-sm fw-600">' + U.money(co.total) + '</span></div></div>';
                }
                bh += '</div></div>';
            }
            bh += '</div>';
            body.innerHTML = bh;

            var cards = body.querySelectorAll('.kanban__card');
            for (var di = 0; di < cards.length; di++) {
                cards[di].addEventListener('dragstart', function (e) {
                    e.dataTransfer.setData('text/plain', this.getAttribute('data-oid'));
                    this.classList.add('is-dragging');
                });
                cards[di].addEventListener('dragend', function () { this.classList.remove('is-dragging'); });
                cards[di].addEventListener('click', function () { openOrder(ctx, this.getAttribute('data-oid')); });
            }
            var cols = body.querySelectorAll('.kanban__col');
            for (var ki = 0; ki < cols.length; ki++) {
                (function (col) {
                    col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('is-over'); });
                    col.addEventListener('dragleave', function () { col.classList.remove('is-over'); });
                    col.addEventListener('drop', function (e) {
                        e.preventDefault();
                        col.classList.remove('is-over');
                        var oid = e.dataTransfer.getData('text/plain');
                        var stage = col.getAttribute('data-stage');
                        var o = S.order(oid);
                        if (!o || o.status === stage) return;
                        /* Cancelling/refunding restocks and drops revenue - never
                           from a stray drag without the same confirm the table uses. */
                        if (stage === 'cancelled' || stage === 'refunded') {
                            App.confirm({ title: 'Move ' + o.id + ' to ' + stage + '?', message: '<p class="t-body">This restocks the order and removes it from revenue. It cannot be undone from here.</p>', okText: 'Yes, ' + stage, danger: true }).then(function (ok) {
                                if (!ok) return;
                                if (moveOrder(S, App, o, stage)) {
                                    App.toast(o.id + ' moved to ' + stage, 'ok', 'Orders');
                                    app().badges();
                                    draw(root, ctx);
                                }
                            });
                            return;
                        }
                        if (moveOrder(S, App, o, stage)) {
                            App.toast(o.id + ' moved to ' + stage, 'ok', 'Orders');
                            app().badges();
                            draw(root, ctx);
                        }
                    });
                })(cols[ki]);
            }
            return;
        }

        if (!list.length) {
            body.innerHTML = U.empty('receipt', 'No orders match', 'Adjust the filters, or wait for the storefront to write its first order.');
            return;
        }
        var h = '<div class="cards"><div class="cards__selectbar"><label class="check"><input type="checkbox" id="orSelAll"></label><span>Select all</span></div>';
        for (var i = 0; i < list.length; i++) {
            var o = list[i];
            var nx = allowedNext(S, o);
            h += '<div class="card-row"><div class="card-row__check"><label class="check"><input type="checkbox" data-osel="' + U.esc(o.id) + '"></label></div>' +
                '<div class="card-row__main">' +
                    '<div class="card-row__topline">' +
                        '<div class="card-row__title"><div class="mono-id">' + U.esc(o.orderNumber || o.id) + '</div>' +
                        '<div class="table__secondary">' + U.esc((o.shipping && o.shipping.name) || 'Guest') + ' - ' + U.esc(((o.shipping && o.shipping.city) || '') + ((o.shipping && o.shipping.country) ? ', ' + o.shipping.country : '')) + ' - ' + (o.items || []).length + ' items - ' + App.ago(o.date) + '</div></div>' +
                        '<div class="card-row__side"><span class="card-row__price">' + U.money(o.total) + '</span>' +
                        '<div class="card-row__actions">' +
                            (nx ? '<button class="btn btn--sm" data-adv="' + U.esc(o.id) + '" type="button" title="Advance to ' + nx + '">' + A().icon('zap', 12) + nx + '</button>' : '') +
                            '<button class="icon-btn" data-view="' + U.esc(o.id) + '" type="button" title="Details">' + A().icon('eye', 14) + '</button>' +
                        '</div></div>' +
                    '</div>' +
                    '<div class="card-row__meta">' + U.statusBadge(o.status) + ' ' + flagBadges(o) + '</div>' +
                '</div></div>';
        }
        h += '</div>';
        if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.hasMore && window.TrendaryoAdminSync.hasMore('orders')) {
            h += '<div style="padding:14px;text-align:center;"><button class="btn btn--sm" data-more-orders type="button">Load more orders</button></div>';
        }
        body.innerHTML = h;

        var selAll = body.querySelector('#orSelAll');
        if (selAll) selAll.addEventListener('change', function () {
            var boxes = body.querySelectorAll('[data-osel]');
            for (var b = 0; b < boxes.length; b++) boxes[b].checked = this.checked;
            updateBulk(root, ctx);
        });
        body.addEventListener('change', function (e) {
            if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-osel')) updateBulk(root, ctx);
        });
        body.addEventListener('click', function (e) {
            var t;
            if ((t = e.target.closest('[data-more-orders]'))) {
                t.disabled = true;
                window.TrendaryoAdminSync.loadMore('orders').then(function (ok) { if (ok) draw(root, ctx); else t.disabled = false; });
                return;
            }
            if ((t = e.target.closest('[data-view]'))) { openOrder(ctx, t.getAttribute('data-view')); return; }
            if ((t = e.target.closest('[data-adv]'))) {
                var aid = t.getAttribute('data-adv');
                var ao = S.order(aid);
                var an = allowedNext(S, ao);
                if (moveOrder(S, App, ao, an)) {
                    App.toast(ao.id + ' advanced to ' + an, 'ok', 'Orders');
                    app().badges();
                    draw(root, ctx);
                }
            }
        });
        updateBulk(root, ctx);
    }

    /* ---------- order detail drawer ---------- */

    function openOrder(ctx, oid) {
        var S = ctx.S, App = ctx.App, A2 = A();
        var o = S.order(oid);
        if (!o) { App.toast('Order not found', 'warn'); return; }
        var stages = S.STATUS_FLOW;
        var curIdx = stages.indexOf(o.status);
        var pipe = '';
        for (var i = 0; i < stages.length; i++) {
            var state = (curIdx >= 0 && i <= curIdx) ? ' is-done' : '';
            if (curIdx >= 0 && i === curIdx) state = ' is-current';
            if (curIdx < 0) state = '';
            pipe += '<span class="pipeline__step' + state + '">' + stages[i] + '</span>';
            if (i < stages.length - 1) pipe += '<span class="pipeline__arrow">&#8594;</span>';
        }
        if (curIdx < 0) {
            pipe += ' <span class="badge badge--danger" style="margin-left:8px;">' + U.esc(o.status) + '</span>';
        }
        var items = o.items || [];
        var itemsHtml = '';
        for (var j = 0; j < items.length; j++) {
            var it = items[j];
            var p = S.product(it.id);
            itemsHtml += '<div class="row row--between" style="padding:8px 0;border-bottom:1px solid var(--line-soft);">' +
                '<div style="min-width:0;"><div class="fs-sm fw-600 t-truncate">' + U.esc(it.name || (p ? p.name : 'Item #' + it.id)) + '</div>' +
                '<div class="fs-xs t-mute">x' + (it.qty || 1) + (p ? ' - ' + U.esc(String(p.price)) + ' each' : '') + '</div></div>' +
                '<div class="fs-sm fw-600">' + U.money((it.price || 0) * (it.qty || 1)) + '</div></div>';
        }
        var hist = (o.history || []).slice().reverse();
        var histHtml = '';
        for (var k2 = 0; k2 < hist.length; k2++) {
            histHtml += '<div class="row row--between fs-sm" style="padding:5px 0;"><span>' + U.esc(hist[k2].status) + '</span><span class="t-mute fs-xs">' + App.dateTime(hist[k2].at) + '</span></div>';
        }
        if (!histHtml) histHtml = '<div class="fs-sm t-mute">No status history recorded.</div>';
        var nx = allowedNext(S, o);
        var sh = o.shipping || {};

        /* Hold / SLA / attention notice (F5/F6/F9) */
        var notice = '';
        if (o.riskLevel === 'review' || o.riskLevel === 'disputed') {
            notice += '<div class="panel" style="border-left:3px solid var(--danger,#e5484d);margin-bottom:12px;"><div class="panel__body panel__body--tight">' +
                '<div class="fs-sm fw-600">Risk hold - ' + U.esc(o.riskLevel) + '</div>' +
                '<div class="fs-xs t-mute">Auto-fulfilment is blocked and refunds are paused until this is released.</div></div></div>';
        }
        if (o.slaBreached) {
            notice += '<div class="panel" style="border-left:3px solid var(--warn,#f5a623);margin-bottom:12px;"><div class="panel__body panel__body--tight">' +
                '<div class="fs-sm fw-600">Supplier SLA breached</div>' +
                '<div class="fs-xs t-mute">' + U.esc(o.attentionReason || 'Not shipped within the lead time.') + '</div></div></div>';
        } else if (o.needsAttention && !o.riskLevel) {
            notice += '<div class="panel" style="border-left:3px solid var(--accent,#6366f1);margin-bottom:12px;"><div class="panel__body panel__body--tight">' +
                '<div class="fs-sm fw-600">Needs attention</div>' +
                '<div class="fs-xs t-mute">' + U.esc(o.attentionReason || '') + '</div></div></div>';
        }

        App.drawer.open({
            title: o.orderNumber || o.id,
            sub: (o.orderNumber && o.orderNumber !== o.id ? '#' + o.id + ' - ' : '') + 'Placed ' + App.dateTime(o.date) + (o.eta ? ' - ETA ' + App.date(o.eta) : ''),
            body: notice + '<div class="pipeline" style="margin-bottom:16px;">' + pipe + '</div>' +
                '<div class="grid grid--2" style="margin-bottom:16px;">' +
                    '<div><div class="t-label" style="margin-bottom:6px;">Ship to</div><div class="fs-sm">' + U.esc(sh.name || '-') + '<br>' + U.esc(sh.address || '') + '<br>' + U.esc((sh.city || '') + (sh.country ? ', ' + sh.country : '')) + '</div></div>' +
                    '<div><div class="t-label" style="margin-bottom:6px;">Totals</div><div class="fs-sm">Items: <b>' + items.length + '</b><br>Units: <b>' + (o.items || []).reduce(function (s, x) { return s + (x.qty || 1); }, 0) + '</b><br>Total: <b class="text-accent">' + U.money(o.total) + '</b></div></div>' +
                '</div>' +
                '<div class="t-label" style="margin-bottom:6px;">Items</div>' + itemsHtml +
                '<div class="t-label" style="margin:16px 0 6px;">Status history</div><div class="panel" style="background:var(--surface-2);"><div class="panel__body panel__body--tight">' + histHtml + '</div></div>' +
                '<div class="t-label" style="margin:16px 0 6px;">Supplier orders</div><div id="orSupplierOrders" class="panel"><div class="panel__body"><span class="spinner"></span> Loading...</div></div>',
            foot: '<span class="spacer"></span>' +
                '<button class="btn btn--sm" data-oroute type="button" title="Route every line to its supplier">' + A2.icon('truck', 13) + 'Route to suppliers</button>' +
                ((o.riskLevel === 'review' || o.riskLevel === 'disputed') ? '<button class="btn btn--sm" data-orr type="button" title="Clear the risk hold">' + A2.icon('shieldCheck', 13) + 'Release risk hold</button>' : '') +
                (canMove(o, 'cancelled') && o.status !== 'delivered' ? '<button class="btn btn--danger btn--sm" data-oc type="button">Cancel</button>' : '') +
                (canMove(o, 'refunded') ? '<button class="btn btn--sm" data-orf type="button">Mark refunded</button>' : '') +
                (o.paymentStatus === 'paid' ? '<button class="btn btn--sm" data-opr type="button">Refund payment</button>' : '') +
                (nx ? '<button class="btn btn--primary" data-onx type="button">' + A2.icon('zap', 13) + 'Advance to ' + nx + '</button>' : '<span class="badge badge--ok">Journey complete</span>'),
            onMount: function (root) {
                /* Manual routing: the same engine the checkout + sweep use. */
                var routeBtn = root.querySelector('[data-oroute]');
                if (routeBtn) routeBtn.addEventListener('click', function () {
                    routeBtn.disabled = true;
                    window.API.request('/admin/supplier-fulfill', { method: 'POST', body: { orderId: o.id } }).then(function (res) {
                        var d = (res && res.data) || {};
                        App.toast('Routed to ' + ((d.supplierIds || []).length) + ' supplier(s) - ' + (d.submitted || 0) + ' submitted, ' + (d.pending || 0) + ' pending', 'ok', 'Orders');
                        App.drawer.close();
                        if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.reloadOrders) window.TrendaryoAdminSync.reloadOrders();
                        if (app().current === 'orders') App.route();
                    }, function (err) {
                        routeBtn.disabled = false;
                        App.toast((err && err.message) || 'Routing failed', 'danger', 'Orders');
                    });
                });

                var soBox = root.querySelector('#orSupplierOrders');
                if (soBox && window.API) {
                    window.API.request('/admin/supplier-orders?orderId=' + encodeURIComponent(o.id) + '&limit=20').then(function (res) {
                        var rows = (res && res.data) || [];
                        if (!rows.length) {
                            soBox.innerHTML = '<div class="panel__body fs-sm t-mute">No supplier orders yet - route this order or wait for the automation sweep.</div>';
                            return;
                        }
                        var sh = '<div class="panel__body panel__body--tight"><table class="table table--compact"><tbody>';
                        for (var si = 0; si < rows.length; si++) {
                            var sr = rows[si];
                            sh += '<tr><td><div class="table__primary">' + U.esc(sr.supplierName || sr.supplierId) + '</div>' +
                                '<div class="table__secondary">' + (sr.items || []).length + ' item(s)' + (sr.externalOrderId ? ' - ' + U.esc(sr.externalOrderId) : '') + '</div></td>' +
                                '<td>' + U.statusBadge(sr.status) + '</td>' +
                                '<td class="fs-sm t-mute">' + (sr.trackingNumber ? U.esc(sr.trackingNumber) : '-') + '</td></tr>';
                        }
                        soBox.innerHTML = sh + '</tbody></table></div>';
                    }, function () {
                        soBox.innerHTML = '<div class="panel__body fs-sm t-mute">Could not load supplier orders.</div>';
                    });
                }

                var nxBtn = root.querySelector('[data-onx]');
                if (nxBtn) nxBtn.addEventListener('click', function () {
                    if (!moveOrder(S, App, o, nx)) return;
                    App.toast(o.id + ' advanced to ' + nx, 'ok', 'Orders');
                    App.drawer.close();
                    app().badges();
                    if (app().current === 'orders') App.route();
                });
                var cBtn = root.querySelector('[data-oc]');
                if (cBtn) cBtn.addEventListener('click', function () {
                    App.confirm({ title: 'Cancel this order?', message: '<p class="t-body"><b>' + U.esc(o.id) + '</b> leaves the revenue totals immediately.</p>', okText: 'Cancel order', danger: true }).then(function (ok) {
                        if (!ok) return;
                        if (!moveOrder(S, App, o, 'cancelled')) return;
                        App.toast(o.id + ' cancelled', 'ok', 'Orders');
                        App.drawer.close();
                        app().badges();
                        if (app().current === 'orders') App.route();
                    });
                });
                var rBtn = root.querySelector('[data-orf]');
                if (rBtn) rBtn.addEventListener('click', function () {
                    App.confirm({ title: 'Mark as refunded?', message: '<p class="t-body">Records the refund on the ledger only. To actually return the money use <b>Refund payment</b>.</p>', okText: 'Mark refunded' }).then(function (ok) {
                        if (!ok) return;
                        if (!moveOrder(S, App, o, 'refunded')) return;
                        App.toast(o.id + ' marked refunded', 'ok', 'Orders');
                        App.drawer.close();
                        if (app().current === 'orders') App.route();
                    });
                });
                /* Real money refund: Stripe charge + order state + restock in
                   one server call (api/payments/refund.js). */
                var prBtn = root.querySelector('[data-opr]');
                if (prBtn) prBtn.addEventListener('click', function () {
                    App.confirm({ title: 'Refund the payment?', message: '<p class="t-body">Refunds the Stripe charge for <b>' + U.esc(o.id) + '</b> and restocks the order. This moves real money.</p>', okText: 'Refund payment', danger: true }).then(function (ok) {
                        if (!ok) return;
                        prBtn.disabled = true;
                        window.API.request('/payments/refund', { method: 'POST', body: { orderId: o.id } }).then(function (res) {
                            var d = (res && res.data) || {};
                            App.toast('Refunded ' + U.money(d.amount || 0) + ' - Stripe refund ' + (d.refundId || 'sent'), 'ok', 'Orders');
                            App.drawer.close();
                            if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.reloadOrders) window.TrendaryoAdminSync.reloadOrders();
                            if (app().current === 'orders') App.route();
                        }, function (err) {
                            prBtn.disabled = false;
                            App.toast((err && err.message) || 'Refund failed', 'danger', 'Orders');
                        });
                    });
                });
                /* F6: server-side risk release. */
                var relBtn = root.querySelector('[data-orr]');
                if (relBtn) relBtn.addEventListener('click', function () {
                    if (!window.API) return;
                    relBtn.classList.add('is-busy');
                    window.API.request('/orders/' + encodeURIComponent(o.id), { method: 'PUT', body: { riskRelease: true } })
                        .then(function () {
                            App.toast('Risk hold released - order can fulfil again', 'ok', 'Orders');
                            if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.reloadOrders) window.TrendaryoAdminSync.reloadOrders();
                            App.drawer.close();
                            if (app().current === 'orders') App.route();
                        })
                        .catch(function (err) {
                            relBtn.classList.remove('is-busy');
                            App.toast('Release failed: ' + ((err && err.message) || 'unknown error'), 'danger', 'Orders');
                        });
                });
            }
        });
    }

    /* ================================================================
       CUSTOMERS
       ================================================================ */
    var stC = { q: '', source: '' };

    V.customers = {
        title: 'Customers',
        icon: 'users',
        sub: 'One ledger from every signal - orders, newsletter, accounts and admin contacts',
        render: function (root, ctx) {
            var S = ctx.S, App = ctx.App;
            var list = S.customers();
            var totalSpend = 0, repeat = 0, i;
            for (i = 0; i < list.length; i++) { totalSpend += list[i].spend; if (list[i].orders > 1) repeat++; }
            var avgSpend = list.length ? totalSpend / list.length : 0;

            root.innerHTML = U.head('Customers', list.length + ' contacts on the ledger',
                '<button class="btn btn--sm" id="cuExport" type="button">' + A().icon('download', 13) + 'Export</button>' +
                '<button class="btn btn--primary btn--sm" id="cuAdd" type="button">' + A().icon('plus', 13) + 'Add customer</button>') +

            '<div class="grid grid--5" style="margin-bottom:16px;">' +
                U.kpi('users', 'stat__icon--accent', 'Contacts', String(list.length), 'every source merged') +
                U.kpi('dollar', '', 'Total spend', U.money(totalSpend), 'from matched orders') +
                U.kpi('chart', '', 'Average spend', U.money(avgSpend), 'per contact') +
                U.kpi('award', 'stat__icon--ok', 'Repeat buyers', String(repeat), 'more than one order') +
                U.kpi('mail', '', 'Newsletter', String(S.newsletter().length), 'subscribers on the list') +
            '</div>' +

            '<div class="panel"><div class="toolbar">' +
                '<div class="search">' + A().icon('search', 14) + '<input id="cuQ" type="text" placeholder="Search name, email, city..."></div>' +
                '<select class="filter-select" id="cuSource"><option value="">All sources</option><option value="orders">Has orders</option><option value="newsletter">Newsletter</option><option value="account">Signed-in account</option><option value="demo">Demo contacts</option></select>' +
                '<span class="filter-count" id="cuCount"></span></div>' +
                '<div class="cards-wrap" id="cuTable"></div></div>';

            root.querySelector('#cuQ').addEventListener('input', App.debounce(function () { stC.q = this.value; drawC(root, ctx); }, 220));
            root.querySelector('#cuSource').addEventListener('change', function () { stC.source = this.value; drawC(root, ctx); });
            root.querySelector('#cuAdd').addEventListener('click', function () { addCustomerModal(ctx); });
            root.querySelector('#cuExport').addEventListener('click', function () {
                var rows = [];
                var all = S.customers();
                for (var j = 0; j < all.length; j++) {
                    rows.push({ name: all[j].name, email: all[j].email, city: all[j].city, country: all[j].country, orders: all[j].orders, spend: all[j].spend, sources: all[j].sources.join('|'), lastOrder: (all[j].lastAt || '').slice(0, 10) });
                }
                if (rows.length) App.csv(rows, 'trendaryo-customers');
                else App.toast('No contacts yet', 'warn');
            });

            drawC(root, ctx);
        }
    };

    function drawC(root, ctx) {
        var S = ctx.S, App = ctx.App;
        var all = S.customers();
        var list = [], i;
        var q = stC.q.trim().toLowerCase();
        for (i = 0; i < all.length; i++) {
            var c = all[i];
            if (q && (c.name + ' ' + c.email + ' ' + c.city).toLowerCase().indexOf(q) < 0) continue;
            if (stC.source && c.sources.indexOf(stC.source) < 0) continue;
            list.push(c);
        }
        root.querySelector('#cuCount').textContent = list.length + ' of ' + all.length;
        var el = App.fresh(root.querySelector('#cuTable'));
        if (!list.length) {
            el.innerHTML = U.empty('users', 'No contacts match', 'Adjust the filters - or wait for the first order to land.');
            return;
        }
        var SRC = { demo: 'badge--neutral', newsletter: 'badge--accent', account: 'badge--info', orders: 'badge--ok', admin: 'badge--accent' };
        var h = '<div class="cards">';
        for (i = 0; i < list.length; i++) {
            var c2 = list[i];
            var label = c2.name || c2.email || 'Unknown';
            var ini = (c2.name || c2.email || '?').replace(/@.*$/, '').slice(0, 2).toUpperCase();
            var badges = '';
            for (var j2 = 0; j2 < c2.sources.length; j2++) badges += '<span class="badge ' + (SRC[c2.sources[j2]] || 'badge--neutral') + '">' + c2.sources[j2] + '</span>';
            var removable = String(c2.id).indexOf('nl-') !== 0 && String(c2.id).indexOf('buyer-') !== 0 && String(c2.id) !== 'acct';
            h += '<div class="card-row"><div class="card-row__main">' +
                '<div class="card-row__topline">' +
                    '<div class="card-row__identity"><span class="avatar">' + U.esc(ini) + '</span>' +
                    '<div class="card-row__title"><div class="table__primary t-truncate">' + U.esc(label) + '</div>' +
                    (c2.email ? '<div class="table__secondary t-truncate">' + U.esc(c2.email) + '</div>' : '') + '</div></div>' +
                    '<div class="card-row__side"><span class="card-row__price">' + U.money(c2.spend) + '</span>' +
                    '<div class="card-row__actions">' +
                        '<button class="icon-btn" data-view="' + U.esc(c2.id) + '" type="button" title="Details">' + A().icon('eye', 14) + '</button>' +
                        (removable ? '<button class="icon-btn" data-del="' + U.esc(c2.id) + '" type="button" title="Remove contact">' + A().icon('trash', 14) + '</button>' : '') +
                    '</div></div>' +
                '</div>' +
                '<div class="card-row__meta">' + badges +
                    '<span class="fs-sm t-mute">' + U.esc((c2.city || '-') + (c2.country ? ', ' + c2.country : '')) + '</span>' +
                    '<span class="fs-xs t-mute">' + c2.orders + ' orders</span>' +
                    '<span class="fs-xs t-mute">last ' + (c2.lastAt ? App.ago(c2.lastAt) : '-') + '</span>' +
                '</div>' +
            '</div></div>';
        }
        if (window.TrendaryoAdminSync && window.TrendaryoAdminSync.hasMore && window.TrendaryoAdminSync.hasMore('users')) {
            h += '<div style="padding:14px;text-align:center;"><button class="btn btn--sm" data-more-customers type="button">Load more contacts</button></div>';
        }
        el.innerHTML = h + '</div>';

        el.addEventListener('click', function (e) {
            var t;
            if ((t = e.target.closest('[data-more-customers]'))) {
                t.disabled = true;
                window.TrendaryoAdminSync.loadMore('users').then(function (ok) { if (ok) drawC(root, ctx); else t.disabled = false; });
                return;
            }
            if ((t = e.target.closest('[data-del]'))) {
                var del = t.getAttribute('data-del');
                App.confirm({ title: 'Remove contact?', message: '<p class="t-body">The contact leaves the ledger. Order history and newsletter status are untouched.</p>', okText: 'Remove', danger: true }).then(function (ok) {
                    if (!ok) return;
                    S.removeCustomer(del);
                    App.toast('Contact removed', 'ok', 'Customers');
                    drawC(root, ctx);
                });
                return;
            }
            if ((t = e.target.closest('[data-view]'))) {
                var vid = t.getAttribute('data-view');
                for (var k = 0; k < all.length; k++) if (String(all[k].id) === String(vid)) { openCustomer(ctx, all[k]); break; }
            }
        });
    }

    function openCustomer(ctx, c) {
        var S = ctx.S, App = ctx.App, A2 = A();
        var orders = S.customerOrders(c.name, c.city);
        var oh = '';
        for (var i = 0; i < orders.length; i++) {
            var o = orders[i];
            oh += '<div class="row row--between" style="padding:8px 0;border-bottom:1px solid var(--line-soft);cursor:pointer;" data-oid="' + U.esc(o.id) + '">' +
                '<div><div class="mono-id fs-xs">' + U.esc(o.id) + '</div><div class="fs-xs t-mute">' + App.ago(o.date) + '</div></div>' +
                '<div style="text-align:right;">' + U.statusBadge(o.status) + '<div class="fs-sm fw-600 mt-1">' + U.money(o.total) + '</div></div></div>';
        }
        if (!oh) oh = '<div class="fs-sm t-mute">No orders matched to this contact yet.</div>';
        var top = S.topProducts(1);
        var srcBadges = '';
        for (var j = 0; j < c.sources.length; j++) srcBadges += '<span class="badge badge--accent" style="margin-right:4px;">' + c.sources[j] + '</span>';

        App.drawer.open({
            title: c.name || c.email || 'Contact',
            sub: (c.email || 'no email on file') + (c.city ? ' - ' + c.city : ''),
            body: '<div class="row" style="margin-bottom:16px;"><span class="avatar avatar--lg avatar--accent">' + U.esc((c.name || c.email || '?').replace(/@.*$/, '').slice(0, 2).toUpperCase()) + '</span>' +
                '<div>' + srcBadges + (c.note ? '<div class="fs-xs t-mute mt-1">' + U.esc(c.note) + '</div>' : '') + '</div></div>' +
                '<div class="grid grid--3" style="margin-bottom:16px;"><div><div class="t-label">Orders</div><div class="t-title">' + c.orders + '</div></div>' +
                '<div><div class="t-label">Spend</div><div class="t-title">' + U.money(c.spend) + '</div></div>' +
                '<div><div class="t-label">Last order</div><div class="t-title" style="font-size:14px;">' + (c.lastAt ? App.ago(c.lastAt) : '-') + '</div></div></div>' +
                '<div class="t-label" style="margin-bottom:6px;">Matched orders</div><div class="panel" style="background:var(--surface-2);"><div class="panel__body panel__body--tight">' + oh + '</div></div>',
            foot: '<span class="spacer"></span>' +
                (c.email ? '<button class="btn btn--sm" data-nl type="button">' + A2.icon('mail', 13) + 'Add to newsletter</button>' : '') +
                '<button class="ai-chip" type="button" data-outreach>' + A2.icon('sparkles', 12) + 'Draft outreach email</button>',
            onMount: function (root) {
                root.addEventListener('click', function (e) {
                    var t = e.target.closest('[data-oid]');
                    if (t) openOrder(ctx, t.getAttribute('data-oid'));
                });
                var nlBtn = root.querySelector('[data-nl]');
                if (nlBtn) nlBtn.addEventListener('click', function () {
                    if (S.newsletterAdd(c.email)) App.toast(c.email + ' added to the newsletter', 'ok', 'Customers');
                    else App.toast('Already on the list', 'info', 'Customers');
                });
                var outBtn = root.querySelector('[data-outreach]');
                if (outBtn) outBtn.addEventListener('click', function () {
                    outBtn.classList.add('is-busy');
                    ctx.AI.run('emailCampaign', { goal: 're-engage ' + (c.name || c.email) + ' with something worth coming back for', product: top.length ? top[0].name : '' }).then(function (res) {
                        outBtn.classList.remove('is-busy');
                        V.util.aiReview({ title: 'Outreach draft for ' + (c.name || c.email), meta: res.provider + ' - ' + res.ms + 'ms', text: res.text, applyText: 'Copy email', onApply: function () { try { navigator.clipboard.writeText(res.text); App.toast('Email copied', 'ok'); } catch (e2) { App.toast('Copy failed', 'warn'); } }, onRedo: function (done) { ctx.AI.run('emailCampaign', { goal: 're-engage ' + (c.name || c.email) }, { silent: true }).then(function (r2) { done(r2.text); }); } });
                    }, function () { outBtn.classList.remove('is-busy'); App.toast('Generation failed', 'danger', 'AI'); });
                });
            }
        });
    }

    function addCustomerModal(ctx) {
        var App = ctx.App;
        var wrap = document.createElement('div');
        wrap.className = 'modal is-open';
        wrap.innerHTML = '<div class="modal__dialog modal__dialog--sm"><div class="modal__head"><div><div class="modal__title">Add customer</div><div class="modal__sub">A contact on the admin ledger</div></div>' +
            '<button class="modal__close" type="button" data-x>' + A().icon('x', 15) + '</button></div><div class="modal__body">' +
            '<div class="field"><label class="field__label">Name</label><input class="input" id="acName"></div>' +
            '<div class="field"><label class="field__label">Email</label><input class="input input--mono" id="acEmail" type="email"></div>' +
            '<div class="field-row"><div class="field"><label class="field__label">City</label><input class="input" id="acCity"></div><div class="field"><label class="field__label">Country</label><input class="input" id="acCountry"></div></div>' +
            '<div class="field"><label class="field__label">Note</label><input class="input" id="acNote" placeholder="Optional"></div>' +
            '</div><div class="modal__foot"><span class="spacer"></span><button class="btn" type="button" data-dc>Cancel</button><button class="btn btn--primary" type="button" data-ok>Add contact</button></div></div>';
        document.body.appendChild(wrap);
        wrap.addEventListener('click', function (e) {
            if (e.target === wrap || e.target.closest('[data-x]') || e.target.closest('[data-dc]')) { wrap.remove(); return; }
            if (e.target.closest('[data-ok]')) {
                var name = wrap.querySelector('#acName').value.trim();
                var email = wrap.querySelector('#acEmail').value.trim();
                if (!name && !email) { App.toast('Give at least a name or an email', 'warn'); return; }
                ctx.S.addCustomer({ name: name, email: email, city: wrap.querySelector('#acCity').value.trim(), country: wrap.querySelector('#acCountry').value.trim(), note: wrap.querySelector('#acNote').value.trim() });
                App.toast('Contact added', 'ok', 'Customers');
                wrap.remove();
                App.route();
            }
        });
    }

})();
