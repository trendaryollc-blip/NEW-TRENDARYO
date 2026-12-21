/**
 * TRENDARYO ADMIN - Users & Roles
 * Customer accounts, staff and admins. Backed by /api/admin/users
 * (list) and /api/admin/users/:id (role/status edit, delete).
 */
(function () {
    'use strict';

    var V = window.TrendaryoAdminViews = window.TrendaryoAdminViews || {};
    var U = V.util;

    function app() { return window.TrendaryoAdminApp; }
    function A() { return window.TrendaryoAdmin; }

    var st = { q: '', status: '', page: 1, limit: 25, total: 0, pages: 1, loaded: false };

    function badge(status) {
        if (status === 'banned') return '<span class="badge badge--danger">banned</span>';
        if (status === 'suspended') return '<span class="badge badge--warn">suspended</span>';
        return '<span class="badge badge--ok">active</span>';
    }

    V.users = {
        title: 'Users',
        icon: 'users',
        sub: 'Customer accounts, staff and admin roles',
        render: function (root, ctx) {
            var App = ctx.App;

            root.innerHTML = U.head('Users', 'Every account in the store - change roles, suspend, or delete', '') +
                '<div class="panel"><div class="toolbar">' +
                    '<div class="search">' + A().icon('search', 14) + '<input id="usQ" type="text" placeholder="Search email or name..."></div>' +
                    '<select class="select" id="usStatus"><option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="banned">Banned</option></select>' +
                    '<span class="spacer"></span>' +
                    '<button class="btn btn--sm" id="usReload" type="button">' + A().icon('refresh', 13) + 'Reload</button>' +
                '</div>' +
                '<div class="table-wrap" id="usTable"></div>' +
                '<div class="panel__foot"><span class="fs-xs t-mute" id="usCount"></span><span class="spacer"></span>' +
                    '<button class="btn btn--sm" id="usPrev" type="button">Previous</button>' +
                    '<button class="btn btn--sm" id="usNext" type="button">Next</button></div></div>';

            function query() {
                var qs = '?page=' + st.page + '&limit=' + st.limit;
                if (st.q) qs += '&search=' + encodeURIComponent(st.q);
                if (st.status) qs += '&status=' + encodeURIComponent(st.status);
                return qs;
            }

            function draw(rows) {
                var el = root.querySelector('#usTable');
                if (!rows.length) {
                    el.innerHTML = U.empty('users', 'No accounts match', 'Adjust the search or status filter.');
                    return;
                }
                var h = '<table class="table table--compact"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Joined</th><th></th></tr></thead><tbody>';
                for (var i = 0; i < rows.length; i++) {
                    var u = rows[i];
                    var name = [u.firstName, u.lastName].filter(Boolean).join(' ');
                    h += '<tr>' +
                        '<td><div class="table__primary t-truncate">' + U.esc(name || u.email || u.id) + '</div>' +
                        '<div class="table__secondary t-truncate">' + U.esc(u.email || u.id) + '</div></td>' +
                        '<td><span class="badge ' + (u.role === 'admin' ? 'badge--accent' : (u.role === 'staff' ? 'badge--info' : 'badge--neutral')) + '">' + U.esc(u.role || 'user') + '</span></td>' +
                        '<td>' + badge(u.status) + '</td>' +
                        '<td class="fs-sm t-mute nowrap">' + (u.createdAt ? App.date(u.createdAt) : '-') + '</td>' +
                        '<td class="num"><button class="btn btn--sm" data-usmanage="' + U.esc(u.id) + '" type="button">Manage</button></td></tr>';
                }
                el.innerHTML = h + '</tbody></table>';
            }

            function load() {
                var el = root.querySelector('#usTable');
                el.innerHTML = '<div class="t-dim" style="padding:12px;">Loading users...</div>';
                window.API.request('/admin/users' + query()).then(function (res) {
                    var rows = (res && res.data) || [];
                    var pg = (res && res.pagination) || {};
                    st.total = pg.total || rows.length;
                    st.pages = pg.pages || 1;
                    st.loaded = true;
                    draw(rows);
                    root.querySelector('#usCount').textContent = st.total + ' account(s) - page ' + st.page + ' of ' + Math.max(1, st.pages);
                    root.querySelector('#usPrev').disabled = st.page <= 1;
                    root.querySelector('#usNext').disabled = st.page >= st.pages;
                }, function (err) {
                    el.innerHTML = '<div style="padding:12px;color:var(--danger,#f66);">' + U.esc((err && err.message) || 'Could not load users') + '</div>';
                });
            }

            root.querySelector('#usQ').addEventListener('input', App.debounce(function () { st.q = this.value.trim(); st.page = 1; load(); }, 250));
            root.querySelector('#usStatus').addEventListener('change', function () { st.status = this.value; st.page = 1; load(); });
            root.querySelector('#usReload').addEventListener('click', load);
            root.querySelector('#usPrev').addEventListener('click', function () { if (st.page > 1) { st.page--; load(); } });
            root.querySelector('#usNext').addEventListener('click', function () { if (st.page < st.pages) { st.page++; load(); } });
            root.querySelector('#usTable').addEventListener('click', function (e) {
                var t = e.target.closest('[data-usmanage]');
                if (t) manage(t.getAttribute('data-usmanage'));
            });

            function manage(id) {
                window.API.request('/admin/users/' + encodeURIComponent(id)).then(function (res) {
                    var u = (res && res.data) || {};
                    App.drawer.open({
                        title: 'Manage user',
                        sub: u.email || id,
                        body: '<div class="field"><label class="field__label">Role</label><select class="select" id="udRole"><option value="user"' + (u.role === 'user' ? ' selected' : '') + '>user</option><option value="staff"' + (u.role === 'staff' ? ' selected' : '') + '>staff</option><option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>admin</option></select></div>' +
                            '<div class="field"><label class="field__label">Status</label><select class="select" id="udStatus"><option value="active"' + (u.status !== 'suspended' && u.status !== 'banned' ? ' selected' : '') + '>active</option><option value="suspended"' + (u.status === 'suspended' ? ' selected' : '') + '>suspended</option><option value="banned"' + (u.status === 'banned' ? ' selected' : '') + '>banned</option></select></div>' +
                            '<div class="field"><label class="field__label">Note</label><textarea class="textarea" id="udNote" rows="2">' + U.esc(u.note || '') + '</textarea></div>' +
                            '<div class="field__hint">Suspending or banning also disables the Firebase sign-in for this account.</div>',
                        foot: '<button class="btn btn--danger btn--sm" id="udDelete" type="button">' + A().icon('trash', 13) + 'Delete account</button><span class="spacer"></span><button class="btn" id="udCancel" type="button">Cancel</button><button class="btn btn--primary" id="udSave" type="button">Save changes</button>',
                        onMount: function (d) {
                            d.querySelector('#udCancel').addEventListener('click', function () { App.drawer.close(); });
                            d.querySelector('#udSave').addEventListener('click', function () {
                                var btn = this;
                                btn.disabled = true;
                                window.API.request('/admin/users/' + encodeURIComponent(id), {
                                    method: 'PATCH',
                                    body: {
                                        role: d.querySelector('#udRole').value,
                                        status: d.querySelector('#udStatus').value,
                                        note: d.querySelector('#udNote').value
                                    }
                                }).then(function () {
                                    App.toast('User updated', 'ok', 'Users');
                                    App.drawer.close();
                                    load();
                                }, function (err) {
                                    btn.disabled = false;
                                    App.toast((err && err.message) || 'Update failed', 'danger', 'Users');
                                });
                            });
                            d.querySelector('#udDelete').addEventListener('click', function () {
                                App.confirm({ title: 'Delete this account?', message: '<p class="t-body">The Firestore profile and the Firebase sign-in are removed. This cannot be undone.</p>', okText: 'Delete', danger: true }).then(function (ok) {
                                    if (!ok) return;
                                    window.API.request('/admin/users/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
                                        App.toast('User deleted', 'ok', 'Users');
                                        App.drawer.close();
                                        load();
                                    }, function (err) {
                                        App.toast((err && err.message) || 'Delete failed', 'danger', 'Users');
                                    });
                                });
                            });
                        }
                    });
                }, function (err) {
                    App.toast((err && err.message) || 'Could not load user', 'danger', 'Users');
                });
            }

            load();
        }
    };
})();
