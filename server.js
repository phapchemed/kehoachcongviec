'use strict';
const express = require('express'), crypto = require('crypto'), fs = require('fs'), path = require('path');

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const BOT_USER = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
const DEV = process.env.DEV_LOGIN === '1';
const TG_API = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
const REQUIRE_APPROVAL = process.env.REQUIRE_APPROVAL === '1'; // mặc định: tài khoản mới dùng được ngay
const HEADS = (process.env.HEAD_IDS || '').split(',').map(x => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
const SECRET = process.env.SESSION_SECRET || (BOT_TOKEN ? crypto.createHash('sha256').update('sess:' + BOT_TOKEN).digest('hex') : 'dev-only-secret');
const SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === '1' : !DEV;

if (!DEV && (!BOT_TOKEN || !BOT_USER)) { console.error('Thiếu TELEGRAM_BOT_TOKEN hoặc TELEGRAM_BOT_USERNAME.'); process.exit(1); }
if (!HEADS.length) console.warn('Cảnh báo: chưa đặt HEAD_IDS – sẽ không có tài khoản trưởng ban.');
if (!process.env.SESSION_SECRET && !DEV) console.warn('Gợi ý: nên đặt SESSION_SECRET (chuỗi ngẫu nhiên dài).');

const plan = require('./lib/plan');
const store = process.env.DATABASE_URL ? require('./lib/store-pg') : require('./lib/store-file');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- phiên đăng nhập ---------- */
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function setSession(res, uid) {
  const exp = Date.now() + 30 * 864e5, v = uid + '.' + exp;
  res.setHeader('Set-Cookie', `sid=${v}.${sign(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${SECURE ? '; Secure' : ''}`);
}
const clearSession = res => res.setHeader('Set-Cookie', `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}`);
function cookieOf(req, name) { const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '=')); return m ? m.slice(name.length + 1) : ''; }
// Trưởng ban chỉ do biến HEAD_IDS quyết định (không đọc role đã lưu), để đổi HEAD_IDS là hết quyền ngay
/* DEPUTY_IDS: phó phòng khai báo bằng biến môi trường, dạng  ID:mảng,@username:mảng  (mảng: dn = Doanh nghiệp, yt = Y tế) */
const DEPUTY_MAP = {};
for (const part of (process.env.DEPUTY_IDS || '').split(',')) { const m = part.trim().match(/^@?([^:\s]+)\s*:\s*(dn|yt)$/i); if (m) DEPUTY_MAP[m[1].toLowerCase()] = m[2].toLowerCase(); }
const envDeputyField = u => !!u && (DEPUTY_MAP[u.id] || (u.username && DEPUTY_MAP[u.username.toLowerCase()]) || null);
/* ADMIN_IDS: tài khoản quản trị hệ thống (ID hoặc @username, cách nhau dấu phẩy). Quản lý tài khoản, sao lưu/khôi phục, gửi nhắc việc; KHÔNG xem hay sửa nội dung công việc, ghi chú, báo cáo của người khác. */
const ADMINS = (process.env.ADMIN_IDS || '').split(',').map(x => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
const isAdminUser = u => !!u && (ADMINS.includes(u.id) || (!!u.username && ADMINS.includes(u.username.toLowerCase())));
const isHeadUser = u => !!u && (HEADS.includes(u.id) || (u.username && HEADS.includes(u.username.toLowerCase())));
async function loadUser(req) {
  const c = cookieOf(req, 'sid'); const i = c.lastIndexOf('.'); if (i < 0) return null;
  const v = c.slice(0, i); if (!safeEq(sign(v), c.slice(i + 1))) return null;
  const [uid, exp] = v.split('.'); if (!/^\d+$/.test(uid) || Number(exp) < Date.now()) return null;
  const u = await store.getUser(uid); if (!u) return null;
  u.head = isHeadUser(u);
  u.field = FIELD_BY_ID[u.dept] || null;                           // mảng công việc phụ trách (dn / yt / tc)
  u.deputy = !u.head && u.role === 'deputy' && !!u.field;          // phó phòng: xem & giao việc thuộc mảng của mình
  u.manager = u.head || u.deputy;
  u.admin = !u.head && isAdminUser(u);                            // quản trị hệ thống
  u.sysop = u.head || u.admin;                                     // được quản lý tài khoản, sao lưu/khôi phục, gửi nhắc
  u.ok = u.head || u.admin || !!u.approved; return u;
}

/* ---------- đăng nhập Telegram ---------- */
function verifyTelegram(q) {
  if (!q.hash || !q.id || !q.auth_date) return false;
  const data = Object.keys(q).filter(k => k !== 'hash').sort().map(k => `${k}=${q[k]}`).join('\n');
  const key = crypto.createHash('sha256').update(BOT_TOKEN).digest();
  const h = crypto.createHmac('sha256', key).update(data).digest('hex');
  return safeEq(h, String(q.hash)) && Date.now() / 1000 - Number(q.auth_date) < 86400;
}
async function applyEnvDeputy(u) {
  const f = envDeputyField(u); if (!f || isHeadUser(u) || isAdminUser(u)) return;
  if (u.role !== 'deputy' || u.dept !== f || !u.approved) await store.setUser(u.id, { role: 'deputy', dept: f, approved: true });
}
async function loginAs(res, tg) {
  const id = String(tg.id); if (!/^\d+$/.test(id)) return res.status(400).send('ID không hợp lệ');
  const name = [tg.first_name, tg.last_name].filter(Boolean).join(' ') || tg.username || ('Thành viên ' + id);
  const u = await store.upsertUser({ id, name, username: tg.username || null, photo: tg.photo_url || null }, !REQUIRE_APPROVAL);
  if (isHeadUser(u) && (u.role !== 'head' || !u.approved)) await store.setUser(id, { role: 'head', approved: true });
  else if (!isHeadUser(u) && u.role === 'head') await store.setUser(id, { role: 'member' });   // hết là trưởng ban
  if (isAdminUser(u) && !isHeadUser(u) && (!u.approved || u.role === 'head')) await store.setUser(id, { role: 'member', approved: true });
  await applyEnvDeputy(u);
  setSession(res, id); res.redirect('/');
}

/* ---------- quyền truy cập dữ liệu ---------- */
const PATH_RE = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+){0,5}$/;
async function canAccess(u, p, write) {
  const s = p.split('/');
  if (s[0] === 'announcements') return s.length <= 2 && (!write || u.manager || u.admin);   // bảng tin (thông báo, biên bản họp): ai cũng đọc; trưởng ban, phó phòng, quản trị (thư ký) ghi
  if (s[0] === 'calendar') return s.length <= 2 && (!write || u.head || u.admin);   // ngày nghỉ lễ chung: ai cũng đọc; trưởng ban, thư ký ghi
  if (s[0] !== 'members') return false;
  if (s.length === 1) return u.manager;         // danh sách thành viên: trưởng ban, phó phòng
  if (s[2] === 'comments') return write ? !!(u.head || u.deputy) : (u.id === s[1] || u.head || !!u.deputy);   // bình luận: chủ việc chỉ đọc; trưởng ban, phó phòng đọc và viết
  if (u.id === s[1]) return true;               // dữ liệu của chính mình: đọc và ghi
  if (u.admin) return s[2] === 'tasks' && s.length === 4;   // quản trị (thư ký): chỉ đụng tới việc do chính mình tạo (kiểm tra thêm ở assignOk và /doc), không đọc ghi chú, báo cáo, bình luận
  // dữ liệu của người khác: ghi chú và báo cáo chỉ xem (trưởng ban, phó phòng đều không sửa); công việc: trưởng ban toàn bộ, phó phòng theo mảng
  if (s[2] === 'notes' || s[2] === 'reports') return !write && (u.head || u.deputy);
  if (s[2] === 'plans') return !write && !!(u.head || u.deputy);   // kế hoạch ngày của người khác: trưởng ban, phó phòng chỉ xem
  if (u.head) return true;
  return !!u.deputy && s[2] === 'tasks';
}
/* ---------- mảng công việc: phó phòng chỉ xem/giao việc thuộc mảng của mình ---------- */
const FIELDS = [{ id: 'dn', name: 'Doanh nghiệp' }, { id: 'yt', name: 'Y tế' }, { id: 'tc', name: 'Tranh chấp/khiếu nại/lao động' }];
const FIELD_BY_ID = Object.fromEntries(FIELDS.map(f => [f.id, f.name]));
const DEPUTY_FIELD = { dn: 'Doanh nghiệp', yt: 'Y tế' };   // phó phòng chỉ có hai mảng; nhóm việc Tranh chấp vẫn do trưởng ban theo dõi
/* phó phòng chỉ thấy phần kế hoạch ngày thuộc mảng của mình (mục có cat hoặc việc gốc cùng nhóm) */
const isOthersPlan = (u, p) => { const s = p.split('/'); return !u.head && !!u.deputy && s[0] === 'members' && s[1] !== u.id && s[2] === 'plans'; };
async function planForField(uid, d, field) {
  if (!d || typeof d !== 'object') return d;
  const keep = [];
  for (const it of Array.isArray(d.items) ? d.items : []) {
    let c = it.cat; if (!c && it.ref) { const t = await store.getDoc('members/' + uid + '/tasks/' + it.ref); c = t && t.category; }
    if (c === field) keep.push(it);
  }
  return Object.assign({}, d, { items: keep, extras: (Array.isArray(d.extras) ? d.extras : []).filter(x => x && x.cat === field) });
}
const isOthersTask = (u, p) => !u.head && p.split('/')[0] === 'members' && p.split('/')[1] !== u.id && p.split('/')[2] === 'tasks';
async function fieldOk(u, p, write, body) {        // true nếu được thao tác trên tài liệu công việc của người khác
  if (u.admin || !isOthersTask(u, p)) return true;   // quản trị: assignOk kiểm tra riêng
  if (p.split('/').length < 4) return true;         // truy cập cả bộ sưu tập: lọc từng mục khi trả về
  const cur = await store.getDoc(p);
  if (cur && cur.category !== u.field) return false;
  if (write && body !== undefined && (!body || body.category !== u.field)) return false;
  return true;
}
/* công việc của thành viên: trưởng ban, phó phòng chỉ xem + bình luận; chỉ tạo mới (giao việc) và sửa/xoá việc do chính mình giao */
async function assignOk(u, p, write, body) {
  const s = p.split('/');
  if (!write || s[0] !== 'members' || s[2] !== 'tasks' || s[1] === u.id || s.length !== 4) return true;
  const cur = await store.getDoc(p);
  if (u.admin) {                                    // thư ký kiêm quản trị: giao việc thay trưởng ban / phó phòng; chỉ sửa, xoá việc do chính mình tạo
    if (cur && cur.createdBy !== u.id) return false;
    if (body === undefined) return true;
    if (!body || body.createdBy !== u.id || typeof body.assignedBy !== 'string') return false;
    const g = await store.getUser(body.assignedBy);
    return !!g && (isHeadUser(g) || (g.role === 'deputy' && !!FIELD_BY_ID[g.dept] && g.approved && FIELD_BY_ID[g.dept] === body.category));
  }
  if (cur && cur.assignedBy !== u.id) return false;
  if (body !== undefined && (!body || body.assignedBy !== u.id)) return false;
  return true;
}
/* hạn công việc: người nhận việc (không phải trưởng ban) KHÔNG tự sửa hạn qua ghi tài liệu; phải dùng nút Đổi hạn (POST /api/shift).
   Hạn gốc (due0), nhật ký lùi hạn (shifts) và yêu cầu đang chờ duyệt (shiftPend) chỉ máy chủ được đổi. Người giao việc đổi hạn thì hạn gốc đặt lại. */
async function guardTaskDue(u, p, body) {
  const s = p.split('/'); if (s[0] !== 'members' || s[2] !== 'tasks' || s.length !== 4 || !body || typeof body !== 'object') return;
  const cur = await store.getDoc(p), owner = s[1] === u.id && !u.head;
  if (owner) {
    if (cur) { body.shifts = cur.shifts || []; body.shiftPend = cur.shiftPend || null; if (cur.due) { body.due = cur.due; body.due0 = cur.due0 || cur.due; } else body.due0 = body.due || ''; }
    else { body.shifts = Array.isArray(body.shifts) ? body.shifts : []; body.shiftPend = null; body.due0 = body.due0 || body.due || ''; }
  } else if (cur) {
    if (body.due !== cur.due) { body.due0 = body.due || ''; body.shiftPend = null; } else { body.due0 = cur.due0 || body.due0 || ''; body.shiftPend = cur.shiftPend || null; }
    body.shifts = cur.shifts || [];
  } else { body.due0 = body.due || ''; body.shifts = []; body.shiftPend = null; }
}
/* chủ việc không được sửa các trường do cấp trên quyết định; việc tự tạo không được giả mạo người giao; bước checklist mới phải có hạn */
const SUBS = { 'Doanh nghiệp': ['Quan hệ cổ đông nước ngoài', 'Họp hội đồng quản trị', 'Đăng ký doanh nghiệp', 'Chào bán cổ phần', 'Sở hữu trí tuệ', 'Kỷ luật/khiếu nại', 'Khuyến mại', 'Công nợ khó đòi', 'Ủy quyền/phân quyền', 'Rà soát hợp đồng', 'Khác'], 'Y tế': ['Giấy phép hoạt động', 'Giấy phép con', 'Hành nghề khám bệnh chữa bệnh', 'Giấy phép hành nghề', 'Thanh tra/kiểm tra', 'Khác'] };
const ASSIGNED_LOCK = ['title', 'category', 'subcat', 'priority', 'month', 'important', 'assignee', 'assignedBy', 'assignedRole', 'assignedAt', 'asX', 'createdBy', 'fromMinutes', 'fromMinutesTitle', 'fromMinutesDate'];
const ASSIGN_KEYS = ['assignedBy', 'assignedRole', 'assignedAt', 'asX', 'createdBy', 'fromMinutes', 'fromMinutesTitle', 'fromMinutesDate'];
const DATE_RE = /^\d{4}-\d\d-\d\d$/;
async function guardTaskFields(u, p, body) {
  const s = p.split('/'); if (s[0] !== 'members' || s[2] !== 'tasks' || s.length !== 4 || !body || typeof body !== 'object') return null;
  const cur = await store.getDoc(p);
  if (s[1] === u.id) {                                        // người sửa chính là chủ việc
    if (cur && cur.assignedBy) { for (const k of ASSIGNED_LOCK) { if (cur[k] === undefined) delete body[k]; else body[k] = cur[k]; } }
    else if (!cur) {                                          // việc mới: chỉ được mang dấu “được giao” khi là bản chuyển tháng/sao chép của một việc được giao có thật
      const src = body.assignedBy ? (await store.listCol('members/' + s[1] + '/tasks')).map(d => d.data).find(t => t && t.assignedBy === body.assignedBy && t.assignedAt === body.assignedAt && t.title === body.title) : null;
      for (const k of ASSIGN_KEYS) { if (src && src[k] !== undefined) body[k] = src[k]; else delete body[k]; }
      if (src) for (const k of ['title', 'category', 'subcat', 'priority', 'important', 'assignee']) if (src[k] !== undefined) body[k] = src[k];
    }
    else if (!cur.assignedBy) { for (const k of ['assignedBy', 'assignedRole', 'assignedAt', 'createdBy', 'fromMinutes', 'fromMinutesTitle', 'fromMinutesDate']) delete body[k]; delete body.asX; }
  }
  if (body.subcat !== undefined && body.subcat !== '' && !(SUBS[body.category] || []).includes(body.subcat)) return 'subcat';
  if (!cur && SUBS[body.category] && !body.subcat && !body.carriedFrom) return 'subcat';   // việc mới thuộc Doanh nghiệp / Y tế bắt buộc có mục con
  if (body.checklist !== undefined) {
    if (!Array.isArray(body.checklist)) return 'checklist';
    const noDue = new Set(((cur && cur.checklist) || []).filter(c => c && !c.due).map(c => c.t));
    for (const c of body.checklist) {
      if (!c || typeof c !== 'object') return 'checklist';
      if (c.due && !DATE_RE.test(String(c.due))) return 'checklist_due';
      if (String(c.t || '').trim() && !c.due && !noDue.has(c.t)) return 'checklist_due';
    }
  }
  return null;
}
/* giới hạn tốc độ đơn giản trong bộ nhớ */
const hits = new Map();
function rateOk(key, max, winMs) { const now = Date.now(); let h = hits.get(key); if (!h || h.t < now) { h = { t: now + winMs, n: 0 }; hits.set(key, h); } return ++h.n <= max; }
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.t < now) hits.delete(k); }, 10 * 60 * 1000).unref();
/* bình luận công việc: chỉ tác giả sửa/xoá (trưởng ban được xoá mọi bình luận); phó phòng chỉ đọc/viết bình luận của việc thuộc mảng mình */
const isOthersCm = (u, p) => !u.head && p.split('/')[0] === 'members' && p.split('/')[1] !== u.id && p.split('/')[2] === 'comments';
async function commentOk(u, p, write, body) {
  const s = p.split('/');
  if (s[0] !== 'members' || s[2] !== 'comments' || s.length < 4) return true;
  const cur = await store.getDoc(p);
  if (!write) return !isOthersCm(u, p) || !cur || cur.category === u.field;
  if (cur && cur.by !== u.id && !(u.head && body === undefined)) return false;
  if (body !== undefined) {
    if (!body || body.by !== u.id || typeof body.task !== 'string' || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000) return false;
    if (isOthersCm(u, p) && body.category !== u.field) return false;
    body.byName = u.name;
  }
  return true;
}
/* ---------- gửi thông báo sang Telegram ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const h = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
async function pushTelegram(senderId, ann, origin) {
  const users = (await store.listUsers()).filter(u => (isHeadUser(u) || u.approved) && u.id !== senderId);
  const res = { at: Date.now(), sent: 0, total: users.length, failed: [] };
  if (!BOT_TOKEN) { res.dev = true; return res; }
  const body = String(ann.body || '').slice(0, 3400);
  const text = `📢 <b>BPC Flow · Thông báo chung của Ban Pháp chế</b>\n\n${ann.title ? '<b>' + h(ann.title) + '</b>\n' : ''}${h(body)}\n\n<a href="${h(origin)}">Mở ứng dụng</a>`;
  for (const u of users) {
    try {
      const r = await fetch(`${TG_API}/bot${BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: Number(u.id), text, parse_mode: 'HTML', disable_web_page_preview: true }) });
      const j = await r.json().catch(() => ({}));
      if (j.ok) res.sent++; else res.failed.push(u.name);
    } catch (e) { res.failed.push(u.name); }
    await sleep(60);
  }
  return res;
}
/* ---------- nhắc việc quá hạn / sắp đến hạn qua Telegram (mỗi sáng) ---------- */
const REMIND_HOUR = Number(process.env.REMIND_HOUR || 8);   // giờ Việt Nam
const vnNow = () => new Date((Number(process.env.FAKE_NOW_MS) || Date.now()) + 7 * 3600e3);   // FAKE_NOW_MS chỉ dùng khi kiểm thử
const vnDate = () => vnNow().toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
const fdate = s => s.slice(8, 10) + '/' + s.slice(5, 7);
const fdateY = s => fdate(s) + '/' + s.slice(0, 4);
async function tgSend(chatId, text) {
  try {
    const r = await fetch(`${TG_API}/bot${BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: Number(chatId), text, parse_mode: 'HTML', disable_web_page_preview: true }) });
    const j = await r.json().catch(() => ({})); return !!j.ok;
  } catch (e) { return false; }
}
async function collectReminders(today) {
  const users = (await store.listUsers()).filter(u => isHeadUser(u) || u.approved), out = [];
  for (const u of users) {
    const over = [], soon = [], now = [];
    for (const { data: t } of await store.listCol('members/' + u.id + '/tasks')) {
      if (!t || t.status === 'done' || t.carried) continue;
      if (t.snooze && t.snooze > today) continue;
      const lead = t.remindDays == null ? 3 : Number(t.remindDays) || 0;
      if (t.due) {
        const d = dayDiff(t.due, today), it = { title: t.title || '(không tên)', due: t.due, d, imp: !!t.important, cat: t.category };
        if (d < 0) over.push(it); else if (d === 0) now.push(it); else if (d <= lead) soon.push(it);
      }
      for (const c of Array.isArray(t.checklist) ? t.checklist : []) {        // bước có thời hạn riêng trong checklist
        if (!c || c.done || !c.t || !/^\d{4}-\d{2}-\d{2}$/.test(c.due || '')) continue;
        const d = dayDiff(c.due, today), it = { title: String(c.t).slice(0, 200), step: true, parent: t.title || '(không tên)', due: c.due, d, imp: !!t.important, cat: t.category };
        if (d < 0) over.push(it); else if (d === 0) now.push(it); else if (d <= lead) soon.push(it);
      }
    }
    const pl = await store.getDoc('members/' + u.id + '/plans/' + today);      // việc tự thêm vào kế hoạch hôm nay (chưa gắn với công việc nào)
    for (const x of (pl && Array.isArray(pl.items)) ? pl.items : []) if (x && x.t && !x.ref && !x.done) now.push({ title: String(x.t).slice(0, 200), due: today, d: 0, plan: true });
    over.sort((a, b) => a.d - b.d); soon.sort((a, b) => a.d - b.d);
    out.push({ user: u, over, soon, now });
  }
  return out;
}
const MAXL = 25;
const line = (it, who) => `• ${it.imp ? '★ ' : ''}${it.step ? '☑ ' : ''}${h(it.title)}${it.step ? ' <i>(bước của “' + h(it.parent) + '”)</i>' : ''}${who ? ' <i>(' + h(who) + ')</i>' : ''} – hạn ${fdate(it.due)}${it.d < 0 ? ', quá ' + (-it.d) + ' ngày' : it.d === 0 ? ', <b>hôm nay</b>' : ', còn ' + it.d + ' ngày'}`;
function digest(today, over, soon, now, origin) {
  const L = [`⏰ <b>BPC Flow – Nhắc việc ${fdateY(today)}</b>`];
  const block = (title, arr) => { if (!arr.length) return; L.push('', `${title} (${arr.length}):`); arr.slice(0, MAXL).forEach(i => L.push(line(i))); if (arr.length > MAXL) L.push(`… và ${arr.length - MAXL} việc khác`); };
  block('📅 <b>Việc hôm nay</b>', now); block('🔴 <b>Quá hạn</b>', over); block('🟠 <b>Sắp đến hạn</b>', soon);
  L.push('', `<a href="${h(origin)}">Mở BPC Flow</a>`); return L.join('\n');
}
async function runReminders(origin, auto) {      // auto: tin tự động buổi sáng, bỏ qua Chủ nhật, ngày lễ chung và ngày người nhận báo nghỉ; gửi tay thì gửi hết
  const today = vnDate(), res = { date: today, users: 0, sent: 0, failed: 0 };
  const hol = await holidaySet();
  let data = await collectReminders(today);
  if (auto) { const keep = []; for (const d of data) if (await workDay(d.user.id, today, hol)) keep.push(d); data = keep; }
  const team = [];
  for (const { user, over, soon, now } of data) {
    over.forEach(i => team.push(Object.assign({}, i, { who: user.name, uid: user.id })));
    if (!over.length && !soon.length && !now.length) continue;
    res.users++; (await tgSend(user.id, digest(today, over, soon, now, origin))) ? res.sent++ : res.failed++; await sleep(60);
  }
  // Trưởng ban: thêm tổng hợp việc quá hạn của cả ban
  // Trưởng ban: tổng hợp cả ban; phó phòng: tổng hợp thành viên cùng phòng
  for (const m of data.filter(d => isHeadUser(d.user) || (d.user.role === 'deputy' && FIELD_BY_ID[d.user.dept]))) {
    const head = isHeadUser(m.user), fname = FIELD_BY_ID[m.user.dept];
    const others = team.filter(i => i.uid !== m.user.id && (head || i.cat === fname)).sort((a, b) => a.d - b.d);
    if (!others.length) continue;
    const L = [`👥 <b>BPC Flow – Việc quá hạn ${head ? 'của cả ban' : 'mảng ' + fname} (${others.length})</b>`, ''];
    others.slice(0, MAXL).forEach(i => L.push(line(i, i.who))); if (others.length > MAXL) L.push(`… và ${others.length - MAXL} việc khác`);
    L.push('', `<a href="${h(origin)}">Mở BPC Flow</a>`);
    (await tgSend(m.user.id, L.join('\n'))) ? res.sent++ : res.failed++; await sleep(60);
  }
  // Trưởng ban: mỗi sáng nhắc các đề nghị lùi hạn quá 7 ngày còn chờ duyệt
  const pend = [];
  for (const u of (await store.listUsers()).filter(x => isHeadUser(x) || x.approved)) for (const { data: t } of await store.listCol('members/' + u.id + '/tasks')) if (t && t.shiftPend && t.status !== 'done') pend.push({ who: u.name, t });
  if (pend.length) for (const hd of (await store.listUsers()).filter(isHeadUser)) {
    const L = [`🔔 <b>BPC Flow – ${pend.length} đề nghị lùi hạn đang chờ bạn duyệt</b>`, ''];
    pend.slice(0, MAXL).forEach(x => L.push(`• ${h(x.t.title || '(không tên)')} <i>(${h(x.who)})</i> – ${fdateY(x.t.due)} → ${fdateY(x.t.shiftPend.to)}, chờ ${Math.max(0, Math.floor((Date.now() - (x.t.shiftPend.at || Date.now())) / 864e5))} ngày`));
    L.push('', `<a href="${h(origin)}">Mở BPC Flow để duyệt</a>`);
    (await tgSend(hd.id, L.join('\n'))) ? res.sent++ : res.failed++; await sleep(60);
  }
  return res;
}
const appOrigin = () => APP_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '');
async function remindTick() {
  if (!BOT_TOKEN || process.env.REMIND_ENABLED === '0') return;
  const hr = vnNow().getUTCHours(); if (hr < REMIND_HOUR || hr >= 20) return;
  const today = vnDate(), st = await store.getDoc('system/reminder'); if (st && st.date === today) return;
  await store.setDoc('system/reminder', { date: today, at: Date.now() });
  if (new Date(today + 'T00:00:00Z').getUTCDay() === 0 || (await holidaySet()).has(today)) { console.log('Nhắc việc Telegram: bỏ qua (Chủ nhật hoặc ngày lễ)'); return; }
  const r = await runReminders(appOrigin() || 'https://t.me/' + BOT_USER, true); console.log('Nhắc việc Telegram:', JSON.stringify(r));
}
/* ---------- kế hoạch ngày: nhắc lúc 17:00, tự chốt bản nháp lúc 17:30 ---------- */
const vnMinutes = () => { const n = vnNow(); return n.getUTCHours() * 60 + n.getUTCMinutes(); };
const planUsers = async () => (await store.listUsers()).filter(u => u.approved && !isHeadUser(u));   // người phải khai báo: thành viên, phó phòng, thư ký
/* ngày làm việc: không phải Chủ nhật, không phải ngày lễ chung (calendar/holidays), không phải ngày người đó báo nghỉ (plans/<ngày>.off) */
const holidaySet = async () => new Set((((await store.getDoc('calendar/holidays')) || {}).days || []).map(x => x && x.d));
const workDay = async (uid, d, hol) => new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !hol.has(d) && !((await store.getDoc('members/' + uid + '/plans/' + d)) || {}).off;
async function nextFor(uid, today, hol) {
  let n = plan.addDays(today, 1);
  for (let i = 0; i < 70; i++, n = plan.addDays(n, 1)) if (await workDay(uid, n, hol)) return n;
  return null;
}
async function planRemindTick() {
  if (!BOT_TOKEN || process.env.PLAN_REMIND_ENABLED === '0') return;
  const m = vnMinutes(); if (m < 17 * 60 || m >= 17 * 60 + 30) return;
  const today = vnDate(), hol = await holidaySet();
  const st = await store.getDoc('system/planremind'); if (st && st.date === today) return;
  await store.setDoc('system/planremind', { date: today, at: Date.now() });
  let n = 0;
  for (const u of await planUsers()) {
    if (!(await workDay(u.id, today, hol))) continue;       // đang nghỉ, nghỉ lễ hoặc Chủ nhật: không nhắc
    const next = await nextFor(u.id, today, hol); if (!next) continue;
    const d = await store.getDoc('members/' + u.id + '/plans/' + next); if (d && (d.declared || d.locked)) continue;
    await tgSend(u.id, `🗓 <b>Nhắc khai báo kế hoạch</b>\nBạn chưa khai báo kế hoạch ngày ${fdateY(next)}. Hạn khai báo <b>17:30</b>.\n\n<a href="${h(appOrigin() || 'https://t.me/' + BOT_USER)}">Mở BPC Flow</a>`); n++; await sleep(60);
  }
  console.log('Nhắc khai báo kế hoạch:', n);
}
async function planLockTick() {
  const m = vnMinutes(); if (m < 17 * 60 + 30 || m >= 23 * 60) return;
  const today = vnDate(), hol = await holidaySet();
  const st = await store.getDoc('system/planlock'); if (st && st.date === today) return;
  await store.setDoc('system/planlock', { date: today, at: Date.now() });
  let auto = 0;
  for (const u of await planUsers()) {
    if (!(await workDay(u.id, today, hol))) continue;
    const next = await nextFor(u.id, today, hol); if (!next) continue;
    const tasks = (await store.listCol('members/' + u.id + '/tasks')).map(x => x.data).filter(Boolean);
    const planToday = await store.getDoc('members/' + u.id + '/plans/' + today), p = 'members/' + u.id + '/plans/' + next;
    const cur = (await store.getDoc(p)) || { date: next, items: [], removed: [], declared: false, extras: [] };
    if (!cur.declared) { cur.items = plan.materialise(plan.tomorrowItems(tasks, planToday, cur, today, next)); cur.removed = []; cur.auto = true; auto++; }
    cur.date = next; cur.locked = true; cur.lockedAt = Date.now(); await store.setDoc(p, cur); broadcast(p);
  }
  console.log('Chốt kế hoạch sau ngày', today, '– tự chốt bản nháp:', auto);
}
const parentOf = p => p.split('/').slice(0, -1).join('/');

/* ---------- SSE ---------- */
const clients = new Set();
function broadcast(p) {
  const par = parentOf(p); for (const c of clients) { canAccess(c.user, par).then(ok => { if (ok) c.res.write(`data: ${JSON.stringify({ p: par })}\n\n`); }).catch(() => {}); }
}

/* ---------- trang ---------- */
const INDEX = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8').replace('<head>', '<head>\n<script src="/shim.js"></script>');
const shellCss = `body{font:15px/1.5 system-ui,sans-serif;background:#f4f8fd;color:#26354a;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}.box{background:#fff;border:1px solid #e1eaf4;border-radius:16px;padding:28px;max-width:420px;width:92%;text-align:center}h1{font-size:19px;margin:0 0 6px}p{color:#6b7385;margin:6px 0 16px}a.b,button{display:inline-block;border:1px solid #e3e6ec;background:#fff;padding:7px 14px;border-radius:8px;cursor:pointer;color:inherit;text-decoration:none;font:inherit}@media(prefers-color-scheme:dark){body{background:#14171d;color:#e8ebf1}.box{background:#1c212a;border-color:#2c3340}button,a.b{background:#1c212a;border-color:#2c3340}}`;
const page = (t, body) => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t)}</title><style>${shellCss}</style></head><body><div class="box">${body}</div></body></html>`;
const loginPage = () => page('Đăng nhập – BPC Flow', `<h1>⚖️ BPC Flow</h1><p>Ban Pháp chế · Kế hoạch &amp; tiến độ công việc hàng tháng.<br>Đăng nhập bằng tài khoản Telegram của bạn.</p>
${DEV ? `<form action="/auth/dev" method="get" style="margin-bottom:14px"><input name="id" placeholder="Telegram ID (số)" required style="padding:6px"> <input name="name" placeholder="Tên" style="padding:6px"> <button>Đăng nhập thử</button></form>` : ''}
${BOT_USER ? `<script async src="https://telegram.org/js/telegram-widget.js?22" data-telegram-login="${esc(BOT_USER)}" data-size="large" data-auth-url="/auth/telegram" data-request-access="write"></script>` : ''}
<p style="font-size:12px">${REQUIRE_APPROVAL ? 'Lần đầu đăng nhập, tài khoản cần được trưởng ban duyệt.' : 'Lần đầu đăng nhập, tài khoản được tạo tự động.'}</p>`);
const pendingPage = u => page('Chờ duyệt', `<h1>⏳ Đang chờ trưởng ban duyệt</h1><p>Xin chào <b>${esc(u.name)}</b>. Tài khoản Telegram của bạn đã được ghi nhận. Khi trưởng ban duyệt, trang sẽ tự mở.</p><button onclick="fetch('/auth/logout',{method:'POST',headers:{'X-Requested-With':'app'}}).then(()=>location.href='/')">Đăng xuất</button>
<script>setInterval(()=>fetch('/api/me',{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(m=>{if(m&&m.ok)location.reload()}),8000)</script>`);

/* ---------- ứng dụng ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });
app.get('/healthz', (req, res) => res.send('ok'));
app.get('/api/time', (req, res) => res.json({ now: Number(process.env.FAKE_NOW_MS) || Date.now() }));
app.get('/shim.js', (req, res) => res.type('js').sendFile(path.join(__dirname, 'public', 'shim.js')));

app.get('/auth/telegram', async (req, res) => {
  if (!rateOk('a:' + req.ip, 30, 10 * 60 * 1000)) return res.status(429).send(page('Quá nhiều lần thử', '<h1>Thử quá nhiều lần</h1><p>Vui lòng đợi vài phút rồi thử lại.</p>'));
  if (!verifyTelegram(req.query)) return res.status(403).send(page('Lỗi', '<h1>Đăng nhập không hợp lệ</h1><a class="b" href="/">Thử lại</a>'));
  await loginAs(res, req.query);
});
if (DEV) app.get('/auth/dev', async (req, res) => loginAs(res, { id: req.query.id, first_name: req.query.name || 'Dev ' + req.query.id }));
app.post('/auth/logout', (req, res) => { clearSession(res); res.json({ ok: true }); });

app.get('/', async (req, res) => {
  const u = await loadUser(req); res.setHeader('Cache-Control', 'no-store');
  if (!u) return res.send(loginPage());
  if (!u.ok) return res.send(pendingPage(u));
  res.type('html').send(INDEX);
});

// API: yêu cầu đăng nhập; thao tác ghi cần header X-Requested-With (chống CSRF)
const api = express.Router();
api.use(async (req, res, next) => {
  req.user = await loadUser(req); if (!req.user) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'app') return res.status(403).json({ error: 'csrf' });
  next();
});
api.get('/me', (req, res) => res.json({ id: req.user.id, name: req.user.name, role: req.user.head ? 'head' : req.user.deputy ? 'deputy' : 'member', admin: !!req.user.admin, field: req.user.field ? req.user.dept : null, ok: req.user.ok }));
api.get('/fields', (req, res) => res.json(Object.entries(DEPUTY_FIELD).map(([id, name]) => ({ id, name }))));   // mảng của phó phòng
api.use((req, res, next) => (req.path === '/me' || req.user.ok) ? next() : res.status(403).json({ error: 'pending' }));
api.use((req, res, next) => (req.method === 'GET' || rateOk('w:' + req.user.id, 300, 60000)) ? next() : res.status(429).json({ error: 'too_many' }));

api.get('/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n'); const c = { res, user: req.user }; clients.add(c);
  const ka = setInterval(() => res.write(': ka\n\n'), 25000);
  req.on('close', () => { clearInterval(ka); clients.delete(c); });
});
const pathOk = async (req, res, odd) => {
  const p = String(req.query.path || '');
  if (!PATH_RE.test(p) || (p.split('/').length % 2 === 1) !== odd || !(await canAccess(req.user, p, req.method !== 'GET'))) { res.status(403).json({ error: 'forbidden' }); return null; }
  return p;
};
api.get('/col', async (req, res) => {
  const p = await pathOk(req, res, true); if (!p) return;
  let docs = await store.listCol(p);
  if (p === 'members') {            // không liệt kê tài khoản quản trị; phó phòng chỉ thấy thành viên đã duyệt (không gồm trưởng ban)
    const us = new Map((await store.listUsers()).map(x => [x.id, x]));
    docs = docs.filter(d => { const t = us.get(d.id); return d.id === req.user.id || (t && (req.user.head || (!isHeadUser(t) && t.approved))); });
  }
  if (isOthersTask(req.user, p) || isOthersCm(req.user, p)) docs = docs.filter(d => d.data && d.data.category === req.user.field);   // chỉ việc thuộc mảng của mình
  if (isOthersPlan(req.user, p)) docs = await Promise.all(docs.map(async d => Object.assign({}, d, { data: await planForField(p.split('/')[1], d.data, req.user.field) })));
  res.json({ docs });
});
api.get('/doc', async (req, res) => { const p = await pathOk(req, res, false); if (!p) return; if (!(await fieldOk(req.user, p, false)) || !(await commentOk(req.user, p, false))) return res.status(403).json({ error: 'forbidden' }); let d = await store.getDoc(p); if (isOthersPlan(req.user, p)) d = await planForField(p.split('/')[1], d, req.user.field); if (req.user.admin && p.split('/')[1] !== req.user.id && (!d || d.createdBy !== req.user.id)) return res.status(403).json({ error: 'forbidden' }); res.json({ exists: d !== null, data: d }); });
api.put('/doc', express.json({ limit: '1mb' }), async (req, res) => {
  const p = await pathOk(req, res, false); if (!p) return;
  if (!(await fieldOk(req.user, p, true, req.body)) || !(await assignOk(req.user, p, true, req.body)) || !(await commentOk(req.user, p, true, req.body))) return res.status(403).json({ error: 'forbidden' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'bad body' });
  { const bad = await guardTaskFields(req.user, p, req.body); if (bad) return res.status(400).json({ error: bad }); }
  await guardTaskDue(req.user, p, req.body);
  const isAnn = p.startsWith('announcements/');
  const wantTg = isAnn && req.body.tg === true;
  if (isAnn) { req.body.tg = false; if (wantTg) req.body.tgResult = { status: 'sending', at: Date.now() }; }
  const tkP = p.split('/'), tkNew = tkP[0] === 'members' && tkP[2] === 'tasks' && tkP.length === 4 && tkP[1] !== req.user.id && !!req.body.assignedBy && !(await store.getDoc(p));
  const cmP = p.split('/'), isCm = cmP[0] === 'members' && cmP[2] === 'comments' && cmP.length === 4, cmNew = isCm && !(await store.getDoc(p));
  await store.setDoc(p, req.body); broadcast(p); res.json({ ok: true });
  if (tkNew && BOT_TOKEN) {                                      // việc mới được giao: báo cho người nhận qua Telegram
    const origin = APP_URL || `${req.protocol}://${req.get('host')}`, b = req.body;
    (async () => {
      const g = await store.getUser(b.assignedBy), due = /^\d{4}-\d\d-\d\d$/.test(b.due || '') ? b.due.split('-').reverse().join('/') : '';
      await tgSend(tkP[1], `📌 <b>Bạn được giao việc mới</b>\n<b>${h(String(b.title || '').slice(0, 200))}</b>${due ? '\nHạn: ' + due : ''}\nNgười giao: ${h(g ? g.name : '')}${b.fromMinutesTitle ? '\nTheo biên bản họp: ' + h(String(b.fromMinutesTitle).slice(0, 150)) : ''}\n\n<a href="${h(origin)}">Mở BPC Flow</a>`);
    })().catch(e => console.error('Gửi Telegram giao việc lỗi:', e.message));
  }
  if (cmNew && BOT_TOKEN && cmP[1] !== req.user.id) {          // bình luận mới: báo cho chủ công việc qua Telegram
    const origin = APP_URL || `${req.protocol}://${req.get('host')}`;
    (async () => {
      const task = await store.getDoc('members/' + cmP[1] + '/tasks/' + req.body.task);
      const who = (req.user.head ? 'Trưởng ban ' : 'Phó phòng ') + req.user.name, t = String(req.body.text).slice(0, 400);
      await tgSend(cmP[1], `💬 <b>${h(who)}</b> bình luận công việc${task && task.title ? ' <b>' + h(task.title) + '</b>' : ''}:\n\n${h(t)}\n\n<a href="${h(origin)}">Mở BPC Flow</a>`);
    })().catch(e => console.error('Gửi Telegram bình luận lỗi:', e.message));
  }
  if (wantTg) {
    const origin = APP_URL || `${req.protocol}://${req.get('host')}`, ann = req.body;
    pushTelegram(req.user.id, ann, origin).then(async result => {
      const cur = await store.getDoc(p); if (!cur) return;       // đã bị xoá trong lúc gửi
      cur.tgResult = result; await store.setDoc(p, cur); broadcast(p);
    }).catch(e => console.error('Gửi Telegram lỗi:', e.message));
  }
});
api.delete('/doc', async (req, res) => { const p = await pathOk(req, res, false); if (!p) return; if (!(await fieldOk(req.user, p, true)) || !(await assignOk(req.user, p, true)) || !(await commentOk(req.user, p, true))) return res.status(403).json({ error: 'forbidden' }); await store.delDoc(p); broadcast(p); res.json({ ok: true }); });

/* ---------- đổi hạn (lùi hạn): cộng dồn từ hạn gốc; quá 7 ngày phải trưởng ban duyệt ---------- */
const SHIFT_MAX = 7;
const personLabel = async id => { const u = await store.getUser(id); return u ? u.name : 'Thành viên'; };
async function notifyHeads(text) { for (const u of await store.listUsers()) if (isHeadUser(u)) await tgSend(u.id, text); }
async function notifyDeputies(category, text, exceptId) {          // phó phòng của mảng có việc này: chỉ nhận thông báo
  for (const u of await store.listUsers()) if (u.role === 'deputy' && u.approved && !isHeadUser(u) && u.id !== exceptId && FIELD_BY_ID[u.dept] && FIELD_BY_ID[u.dept] === category) await tgSend(u.id, text);
}
const taskTitle = t => h(String(t.title || '').slice(0, 200));
api.post('/shift', express.json(), async (req, res) => {
  const u = req.user; if (u.head) return res.status(403).json({ error: 'forbidden' });
  const b = req.body || {}, days = Math.floor(Number(b.days)), why = String(b.why || '').trim().slice(0, 500);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(b.taskId || '')) || !(days >= 1 && days <= 60)) return res.status(400).json({ error: 'Số ngày không hợp lệ' });
  if (!why) return res.status(400).json({ error: 'Hãy nhập lý do' });
  const p = 'members/' + u.id + '/tasks/' + b.taskId, t = await store.getDoc(p);
  if (!t) return res.status(404).json({ error: 'Không tìm thấy công việc' });
  if (t.status === 'done' || !/^\d{4}-\d\d-\d\d$/.test(t.due || '')) return res.status(400).json({ error: 'Việc đã xong hoặc chưa đặt hạn' });
  if (t.shiftPend) return res.status(400).json({ error: 'Việc này đang chờ trưởng ban duyệt' });
  const base = t.due0 || t.due, to = plan.addDays(t.due, days), cum = plan.dayDiff(to, base), from = t.due, now = Date.now();
  const entry = { from, to, why, days, cum, at: now, over: cum > SHIFT_MAX };
  t.due0 = base; t.shifts = (Array.isArray(t.shifts) ? t.shifts : []).concat(entry); t.updatedAt = now;
  if (cum <= SHIFT_MAX) { entry.s = 'auto'; t.due = to; } else { entry.s = 'pend'; t.shiftPend = { to, why, days, cum, at: now }; }
  await store.setDoc(p, t); broadcast(p); res.json({ ok: true, pending: cum > SHIFT_MAX, due: t.due, cum });
  if (!BOT_TOKEN) return;
  (async () => {
    const who = h(u.name), tt = taskTitle(t), range = `${fdateY(from)} → ${fdateY(to)}`, origin = appOrigin() || 'https://t.me/' + BOT_USER;
    if (cum <= SHIFT_MAX) {
      await notifyHeads(`⏪ <b>${who}</b> đã lùi hạn “${tt}”\n${range} (cộng dồn ${cum} ngày từ hạn gốc ${fdateY(base)})\nLý do: ${h(why)}\n\n<a href="${h(origin)}">Mở BPC Flow</a>`);
      await notifyDeputies(t.category, `ℹ️ ${who} đã lùi hạn “${tt}” đến ${fdateY(to)} (cộng dồn ${cum} ngày). Lý do: ${h(why)}`, u.id);
    } else {
      await notifyHeads(`🔔 <b>CẦN DUYỆT:</b> ${who} xin lùi hạn “${tt}”\n${range} (cộng dồn ${cum} ngày từ hạn gốc ${fdateY(base)}, quá ${SHIFT_MAX} ngày)\nLý do: ${h(why)}\n\nHạn cũ giữ nguyên đến khi bạn duyệt.\n<a href="${h(origin)}">Mở BPC Flow để duyệt</a>`);
      await notifyDeputies(t.category, `ℹ️ ${who} xin lùi hạn “${tt}” đến ${fdateY(to)} (cộng dồn ${cum} ngày). Đang chờ trưởng ban duyệt.`, u.id);
    }
  })().catch(e => console.error('Gửi Telegram lùi hạn lỗi:', e.message));
});
const shiftOwnerTask = async (req, res) => {
  const u = req.user; if (u.head) { res.status(403).json({ error: 'forbidden' }); return null; }
  const id = String((req.body || {}).taskId || ''); if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) { res.status(400).json({ error: 'bad request' }); return null; }
  const p = 'members/' + u.id + '/tasks/' + id, t = await store.getDoc(p);
  if (!t) { res.status(404).json({ error: 'Không tìm thấy công việc' }); return null; }
  return { u, p, t };
};
api.post('/shift/cancel', express.json(), async (req, res) => {      // rút lại đề nghị lùi hạn đang chờ duyệt
  const r = await shiftOwnerTask(req, res); if (!r) return; const { u, p, t } = r;
  if (!t.shiftPend) return res.status(400).json({ error: 'Không có đề nghị nào đang chờ duyệt' });
  const list = Array.isArray(t.shifts) ? t.shifts : []; for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].s === 'pend') { list.splice(i, 1); break; }
  t.shifts = list; t.shiftPend = null; t.updatedAt = Date.now();
  await store.setDoc(p, t); broadcast(p); res.json({ ok: true });
  if (BOT_TOKEN) notifyHeads(`↩️ <b>${h(u.name)}</b> đã rút đề nghị lùi hạn “${taskTitle(t)}”. Không cần duyệt nữa.`).catch(() => {});
});
const UNDO_SHIFT_MS = 10 * 60 * 1000;
api.post('/shift/undo', express.json(), async (req, res) => {        // hoàn tác lần lùi hạn tự cập nhật trong 10 phút
  const r = await shiftOwnerTask(req, res); if (!r) return; const { u, p, t } = r;
  const list = Array.isArray(t.shifts) ? t.shifts : [], e = list[list.length - 1];
  if (!e || e.s !== 'auto' || t.due !== e.to || Date.now() - e.at > UNDO_SHIFT_MS) return res.status(400).json({ error: 'Chỉ hoàn tác được lần lùi hạn vừa rồi trong 10 phút' });
  list.pop(); t.shifts = list; t.due = e.from; t.updatedAt = Date.now();
  await store.setDoc(p, t); broadcast(p); res.json({ ok: true, due: t.due });
  if (BOT_TOKEN) (async () => { const m = `↩️ <b>${h(u.name)}</b> đã hoàn tác lần lùi hạn “${taskTitle(t)}”. Hạn trở lại <b>${fdateY(e.from)}</b>.`; await notifyHeads(m); await notifyDeputies(t.category, m, u.id); })().catch(() => {});
});
api.post('/shift/decide', express.json(), async (req, res) => {
  if (!req.user.head) return res.status(403).json({ error: 'Chỉ trưởng ban được duyệt' });
  const b = req.body || {}, note = String(b.why || '').trim().slice(0, 500);
  if (!/^\d{1,20}$/.test(String(b.uid || '')) || !/^[A-Za-z0-9_-]{1,64}$/.test(String(b.taskId || ''))) return res.status(400).json({ error: 'bad request' });
  if (!b.approve && !note) return res.status(400).json({ error: 'Hãy nhập lý do từ chối' });
  const p = 'members/' + b.uid + '/tasks/' + b.taskId, t = await store.getDoc(p);
  if (!t || !t.shiftPend) return res.status(400).json({ error: 'Không có đề nghị nào đang chờ duyệt' });
  const pend = t.shiftPend, now = Date.now(), list = Array.isArray(t.shifts) ? t.shifts : [];
  let entry = null; for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].s === 'pend') { entry = list[i]; break; }
  if (!entry) { entry = { from: t.due, to: pend.to, why: pend.why, days: pend.days, cum: pend.cum, at: pend.at, over: true }; list.push(entry); }
  entry.s = b.approve ? 'ok' : 'no'; entry.decidedAt = now; entry.decidedBy = req.user.id; if (!b.approve) entry.note = note;
  if (b.approve) t.due = pend.to; t.shiftPend = null; t.shifts = list; t.updatedAt = now;
  await store.setDoc(p, t); broadcast(p); res.json({ ok: true });
  if (!BOT_TOKEN) return;
  (async () => {
    const tt = taskTitle(t), origin = appOrigin() || 'https://t.me/' + BOT_USER, owner = h(await personLabel(b.uid));
    await tgSend(b.uid, b.approve ? `✅ Trưởng ban đã <b>duyệt</b> lùi hạn “${tt}” đến <b>${fdateY(pend.to)}</b>.\n\n<a href="${h(origin)}">Mở BPC Flow</a>` : `❌ Trưởng ban <b>từ chối</b> lùi hạn “${tt}”. Hạn vẫn là <b>${fdateY(t.due)}</b>.\nLý do: ${h(note)}\n\n<a href="${h(origin)}">Mở BPC Flow</a>`);
    await notifyDeputies(t.category, `ℹ️ Trưởng ban đã ${b.approve ? 'duyệt' : 'từ chối'} lùi hạn “${tt}” của ${owner}.`, b.uid);
  })().catch(e => console.error('Gửi Telegram duyệt lùi hạn lỗi:', e.message));
});

api.post('/reminders/run', async (req, res) => {
  if (!req.user.sysop) return res.status(403).json({ error: 'forbidden' });
  if (!BOT_TOKEN) return res.json({ dev: true, users: 0, sent: 0, failed: 0 });
  res.json(await runReminders(appOrigin() || `${req.protocol}://${req.get('host')}`));
});
/* sao lưu toàn bộ dữ liệu (chỉ trưởng ban): tài khoản, công việc, ghi chú, báo cáo, bình luận, thông báo, tệp đính kèm */
api.get('/backup/status', async (req, res) => {
  if (!req.user.sysop) return res.status(403).json({ error: 'forbidden' });
  const m = await store.getDoc('meta/backup'); res.json({ at: m ? m.at : null });
});
api.get('/backup', async (req, res) => {
  if (!req.user.sysop) return res.status(403).json({ error: 'forbidden' });
  const withFiles = req.query.files === '1', now = Date.now();
  const out = { app: 'BPC Flow', version: 1, exportedAt: new Date(now).toISOString(), users: await store.listUsers(), docs: (await store.listAllDocs()).filter(d => !d.path.startsWith('meta/')) };
  const assets = await store.listAssets();
  out.assets = assets.map(a => { const m = { id: a.id, owner: a.owner, name: a.name, type: a.type, size: a.size }; if (withFiles) m.base64 = Buffer.from(a.buf).toString('base64'); return m; });
  await store.setDoc('meta/backup', { at: now, by: req.user.id });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bpcflow-backup-${vnDate()}.json"`);
  res.send(JSON.stringify(out));
});
/* khôi phục từ tệp sao lưu (chỉ trưởng ban): GHI ĐÈ các mục trùng, KHÔNG xoá mục nào đang có */
api.post('/restore', express.json({ limit: '300mb' }), async (req, res) => {
  if (!req.user.sysop) return res.status(403).json({ error: 'forbidden' });
  const b = req.body;
  if (!b || b.app !== 'BPC Flow' || b.version !== 1 || !Array.isArray(b.users) || !Array.isArray(b.docs) || !Array.isArray(b.assets)) return res.status(400).json({ error: 'Tệp không phải bản sao lưu của BPC Flow' });
  const r = { users: 0, docs: 0, assets: 0, skipped: 0 }, parents = new Set();
  for (const u of b.users) {
    if (!u || !/^\d{1,20}$/.test(String(u.id)) || typeof u.name !== 'string') { r.skipped++; continue; }
    const id = String(u.id);
    await store.upsertUser({ id, name: u.name.slice(0, 200), username: typeof u.username === 'string' ? u.username.slice(0, 100) : null, photo: typeof u.photo === 'string' ? u.photo.slice(0, 500) : null, created_at: Number(u.created_at) || Date.now() }, true);
    const role = u.role === 'deputy' ? 'deputy' : 'member', cur = await store.getUser(id);
    if (!isHeadUser(cur) && !isAdminUser(cur)) await store.setUser(id, { role, approved: !!u.approved, dept: FIELD_BY_ID[u.dept] ? u.dept : null });
    r.users++;
  }
  for (const d of b.docs) {
    if (!d || typeof d.path !== 'string' || !PATH_RE.test(d.path) || !/^(members|announcements)(\/|$)/.test(d.path) || !d.data || typeof d.data !== 'object' || Array.isArray(d.data)) { r.skipped++; continue; }
    await store.setDoc(d.path, d.data); parents.add(d.path); r.docs++;
  }
  for (const a of b.assets) {
    if (!a || !/^[A-Za-z0-9_-]{1,64}$/.test(String(a.id)) || typeof a.base64 !== 'string') { r.skipped++; continue; }
    const buf = Buffer.from(a.base64, 'base64');
    await store.putAsset({ id: String(a.id), owner: String(a.owner || ''), name: String(a.name || 'tep').slice(0, 200), type: String(a.type || 'application/octet-stream').slice(0, 100), size: buf.length, buf }); r.assets++;
  }
  parents.forEach(p => broadcast(p));
  res.json(r);
});
api.get('/profiles', async (req, res) => {
  const out = {}; for (const id of String(req.query.ids || '').split(',').filter(x => /^\d+$/.test(x)).slice(0, 200)) { const u = await store.getUser(id); if (u && (u.approved || isHeadUser(u))) out[id] = { name: u.name }; }
  res.json(out);
});
api.get('/assignables', async (req, res) => {        // danh sách người nhận việc và người được giao thay (trưởng ban, phó phòng, thư ký)
  if (!req.user.manager && !req.user.admin) return res.status(403).json({ error: 'forbidden' });
  const us = (await store.listUsers()).filter(u => isHeadUser(u) || u.approved);
  res.json({
    members: us.filter(u => !isHeadUser(u)).map(u => ({ id: u.id, name: u.name })),
    givers: us.filter(u => isHeadUser(u) || (u.role === 'deputy' && FIELD_BY_ID[u.dept])).map(u => ({ id: u.id, name: u.name, role: isHeadUser(u) ? 'head' : 'deputy', dept: isHeadUser(u) ? null : u.dept, field: isHeadUser(u) ? null : FIELD_BY_ID[u.dept] }))
  });
});
api.get('/users', async (req, res) => {
  if (!req.user.manager && !req.user.admin) return res.status(403).json({ error: 'forbidden' });
  let us = await store.listUsers();
  if (!req.user.head) us = us.filter(u => !isHeadUser(u) && (req.user.admin || !isAdminUser(u)));
  res.json(us.map(u => ({ id: u.id, name: u.name, username: u.username, head: isHeadUser(u), role: isHeadUser(u) ? 'head' : isAdminUser(u) ? 'admin' : u.role === 'deputy' ? 'deputy' : 'member', admin: isAdminUser(u), field: FIELD_BY_ID[u.dept] ? u.dept : null, approved: isHeadUser(u) || !!u.approved, created_at: u.created_at })));
});
api.post('/users/:id', express.json(), async (req, res) => {
  if (!req.user.sysop) return res.status(403).json({ error: 'forbidden' });
  const u = await store.getUser(req.params.id); if (!u) return res.status(404).json({ error: 'not found' });
  if (isHeadUser(u)) return res.status(400).json({ error: 'Không thể thay đổi tài khoản trưởng ban' });
  if (isAdminUser(u)) return res.status(400).json({ error: 'Tài khoản quản trị do biến ADMIN_IDS quy định; đổi trong Railway' });
  if (envDeputyField(u) && req.body && (req.body.action === 'setrole' || req.body.action === 'setfield' || req.body.action === 'revoke')) return res.status(400).json({ error: 'Phó phòng này do biến DEPUTY_IDS quy định; đổi trong Railway' });
  const a = req.body && req.body.action;
  if (a === 'approve') await store.setUser(u.id, { approved: true });
  else if (a === 'revoke') await store.setUser(u.id, { approved: false });
  else if (a === 'setfield') { if (req.body.field && !DEPUTY_FIELD[req.body.field]) return res.status(400).json({ error: 'Mảng không hợp lệ' }); await store.setUser(u.id, { dept: req.body.field || null }); }
  else if (a === 'setrole') {
    const r = req.body.role === 'deputy' ? 'deputy' : 'member';
    if (r === 'deputy' && !FIELD_BY_ID[u.dept]) return res.status(400).json({ error: 'Hãy chọn mảng công việc trước' });
    await store.setUser(u.id, { role: r });
  } else return res.status(400).json({ error: 'bad action' });
  res.json({ ok: true });
});

const SAFE_INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/;
api.post('/assets', express.raw({ type: () => true, limit: '25mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'empty' });
  const id = crypto.randomBytes(12).toString('hex');
  let name = 'tep'; try { name = decodeURIComponent(String(req.headers['x-filename'] || 'tep')).slice(0, 200); } catch (e) {}
  const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].slice(0, 100);
  await store.putAsset({ id, owner: req.user.id, name, type, size: req.body.length, buf: req.body });
  res.json({ id, url: '/_blob/' + id, sizeBytes: req.body.length, contentType: type });
});
app.use('/api', api);

app.get('/_blob/:id', async (req, res) => {
  const u = await loadUser(req); if (!u || !u.ok) return res.status(401).send('Cần đăng nhập');
  if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.status(404).end();
  const a = await store.getAsset(req.params.id); if (!a) return res.status(404).end();
  const inline = SAFE_INLINE.test(a.type);
  res.setHeader('Content-Type', inline ? a.type : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'"); res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(a.buf);
});

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'server' }); });
store.init().then(async () => { try { for (const u of await store.listUsers()) { if (u.role === 'head' && !isHeadUser(u)) await store.setUser(u.id, { role: 'member' }); await applyEnvDeputy(u); } } catch (e) { console.error('Hạ quyền trưởng ban cũ lỗi:', e.message); } }).then(() => app.listen(PORT, () => {
  console.log('Chạy tại cổng ' + PORT + (DEV ? ' (DEV_LOGIN)' : '') + ' · Lưu trữ: ' + (process.env.DATABASE_URL ? 'PostgreSQL (bền vững)' : 'tệp JSON (MẤT khi deploy lại nếu không gắn Volume)'));
  setInterval(() => remindTick().catch(e => console.error('remindTick', e.message)), 5 * 60 * 1000);
  setTimeout(() => remindTick().catch(e => console.error('remindTick', e.message)), Number(process.env.REMIND_FIRST_TICK_MS || 30000));
  setInterval(() => planRemindTick().then(planLockTick).catch(e => console.error('planTick', e.message)), Number(process.env.PLAN_TICK_MS || 2 * 60 * 1000));
}));
