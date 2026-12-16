/* Lớp tương thích: cho phép ứng dụng chạy với API `claude.use(...)` nhưng dùng máy chủ riêng (đăng nhập Telegram). */
(function () {
  'use strict';
  window.PHAPCHE_TG = true;
  var H = { 'X-Requested-With': 'app' };
  function api(url, opt) {
    opt = opt || {};
    return fetch(url, Object.assign({ credentials: 'same-origin' }, opt, { headers: Object.assign({}, H, opt.headers || {}) })).then(function (r) {
      if (r.status === 401) { location.href = '/'; throw new Error('unauthorized'); }
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || r.status); });
      return r;
    });
  }
  var mePromise = null, ME = null;
  function loadMe() { return mePromise || (mePromise = api('/api/me').then(function (r) { return r.json(); }).then(function (m) { ME = m; return m; })); }
  var parentOf = function (p) { return p.split('/').slice(0, -1).join('/'); };

  var subs = [];
  function refresh(s) {
    api('/api/col?path=' + encodeURIComponent(s.path)).then(function (r) { return r.json(); }).then(function (j) {
      var sig = JSON.stringify(j.docs); if (sig === s.sig) return; s.sig = sig;
      s.cb({ docs: j.docs.map(function (d) { return { id: d.id, exists: true, data: function () { return d.data; } }; }), metadata: { fromCache: false } });
    }).catch(function (e) { if (s.err) s.err(e); });
  }
  function refreshPath(p) { subs.forEach(function (s) { if (s.path === p) refresh(s); }); }
  try {
    var es = new EventSource('/api/events');
    es.onmessage = function (e) { try { refreshPath(JSON.parse(e.data).p); } catch (x) {} };
  } catch (e) {}
  setInterval(function () { subs.forEach(refresh); }, 20000);

  var DB = {
    collection: function (path) {
      return { onSnapshot: function (cb, err) { var s = { path: path, cb: cb, err: err, sig: null }; subs.push(s); refresh(s); return function () { subs = subs.filter(function (x) { return x !== s; }); }; } };
    },
    doc: function (path) {
      return {
        get: function () { return api('/api/doc?path=' + encodeURIComponent(path)).then(function (r) { return r.json(); }).then(function (j) { return { id: path.split('/').pop(), exists: !!j.exists, data: function () { return j.data; }, metadata: { fromCache: false } }; }); },
        set: function (v) { return api('/api/doc?path=' + encodeURIComponent(path), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }).then(function () { refreshPath(parentOf(path)); }); },
        delete: function () { return api('/api/doc?path=' + encodeURIComponent(path), { method: 'DELETE' }).then(function () { refreshPath(parentOf(path)); }); }
      };
    }
  };
  var USER = {
    id: function () { return loadMe().then(function (m) { return m.id; }); },
    canEdit: function () { return loadMe().then(function (m) { return m.role === 'head'; }); },
    isOwner: function () { return loadMe().then(function (m) { return m.role === 'head'; }); },
    me: function () { return loadMe().then(function (m) { return { id: m.id, name: m.name }; }); },
    profiles: function (ids) { return api('/api/profiles?ids=' + encodeURIComponent(ids.join(','))).then(function (r) { return r.json(); }); }
  };
  var ASSETS = {
    upload: function (file) {
      return api('/api/assets', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name || 'tep') }, body: file }).then(function (r) { return r.json(); });
    }
  };
  var DL = {
    save: function (o) {
      return new Promise(function (resolve) {
        var blob = o.data instanceof Blob ? o.data : new Blob([o.data]);
        var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = o.filename; document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); resolve(); }, 500);
      });
    }
  };
  window.claude = { use: function (name) { var m = { db: DB, user: USER, assets: ASSETS, downloads: DL }; return loadMe().then(function () { return m[name] || null; }, function () { return null; }); } };

  /* ---- Thanh tài khoản: tên, đăng xuất, duyệt thành viên (trưởng ban) ---- */
  document.addEventListener('DOMContentLoaded', function () {
    loadMe().then(function (me) {
      var top = document.querySelector('#acct') || document.querySelector('.top'); if (!top) return;
      var box = document.createElement('div'); box.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:12px';
      var mk = function (t) { var b = document.createElement('button'); b.className = 'btn sm'; b.textContent = t; return b; };
      var who = document.createElement('span'); var head = me.role === 'head'; who.textContent = (head ? '👑 Trưởng ban' : '👤 Thành viên') + ' · ' + me.name; who.style.cssText = 'font-weight:600;padding:2px 8px;border-radius:10px;background:' + (head ? '#fdf0d4;color:#8a5a00' : 'var(--soft);color:var(--ink)'); box.appendChild(who);
      var out = mk('Đăng xuất'); out.onclick = function () { api('/auth/logout', { method: 'POST' }).then(function () { location.href = '/'; }); }; box.appendChild(out);
      if (me.role === 'head') {
        var adm = mk('👥 Thành viên'); box.insertBefore(adm, out); adm.onclick = openAdmin;
        var rm = mk('📨 Gửi nhắc việc ngay'); box.insertBefore(rm, out);
        rm.onclick = function () {
          if (!rm.dataset.sure) { rm.dataset.sure = 1; rm.textContent = 'Bấm lần nữa để gửi cho cả ban'; setTimeout(function () { delete rm.dataset.sure; rm.textContent = '📨 Gửi nhắc việc ngay'; }, 5000); return; }
          delete rm.dataset.sure; rm.textContent = 'Đang gửi…';
          api('/api/reminders/run', { method: 'POST' }).then(function (r) { return r.json(); }).then(function (j) { rm.textContent = j.dev ? 'Chế độ thử: không gửi' : 'Đã gửi ' + j.sent + ' tin' + (j.failed ? ' (' + j.failed + ' lỗi)' : ''); }).catch(function () { rm.textContent = 'Gửi lỗi'; }).then(function () { setTimeout(function () { rm.textContent = '📨 Gửi nhắc việc ngay'; }, 6000); });
        };
        var upd = function () { api('/api/users').then(function (r) { return r.json(); }).then(function (u) { var n = u.filter(function (x) { return !x.approved; }).length; adm.textContent = '👥 Thành viên'; adm.style.fontWeight = n ? '700' : ''; }).catch(function () {}); };
        upd(); setInterval(upd, 30000); window.__admUpd = upd;
      }
      top.appendChild(box);
    }).catch(function () {});
  });
  function openAdmin() {
    var ov = document.createElement('div'); ov.className = 'ov on'; ov.style.zIndex = 90;
    var md = document.createElement('div'); md.className = 'modal'; ov.appendChild(md); document.body.appendChild(ov);
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) ov.remove(); });
    function draw() {
      api('/api/users').then(function (r) { return r.json(); }).then(function (users) {
        md.innerHTML = '';
        var h = document.createElement('h2'); h.textContent = 'Thành viên của ban'; md.appendChild(h);
        var p = document.createElement('div'); p.className = 'mut'; p.style.marginBottom = '8px'; p.textContent = 'Tài khoản Telegram mới tự động dùng được. Bấm “Thu hồi” để chặn một người; bấm “Duyệt” để cho phép lại.'; md.appendChild(p);
        users.sort(function (a, b) { return (a.approved - b.approved) || (a.created_at - b.created_at); }).forEach(function (u) {
          var row = document.createElement('div'); row.className = 'note';
          var tx = document.createElement('div'); tx.className = 'tx';
          tx.textContent = u.name + (u.username ? ' (@' + u.username + ')' : '') + ' · ID ' + u.id + (u.head ? ' · Trưởng ban' : u.approved ? ' · Đã duyệt' : ' · ĐÃ BỊ THU HỒI');
          row.appendChild(tx);
          if (!u.head) {
            var b = document.createElement('button'); b.className = 'btn sm' + (u.approved ? ' danger' : ' pri'); b.textContent = u.approved ? 'Thu hồi' : 'Duyệt';
            b.onclick = function () { api('/api/users/' + u.id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: u.approved ? 'revoke' : 'approve' }) }).then(function () { draw(); if (window.__admUpd) window.__admUpd(); }); };
            row.appendChild(b);
          }
          md.appendChild(row);
        });
        var c = document.createElement('div'); c.style.cssText = 'text-align:right;margin-top:12px'; var cb = document.createElement('button'); cb.className = 'btn'; cb.textContent = 'Đóng'; cb.onclick = function () { ov.remove(); }; c.appendChild(cb); md.appendChild(c);
      });
    }
    draw();
  }
})();
