'use strict';
/* Kế hoạch ngày: tính "việc hôm nay" và bản nháp kế hoạch ngày mai từ danh sách công việc.
   Logic này được sao y sang public/index.html (todayItems / tomorrowItems); sửa một nơi phải sửa cả hai. */
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// ngày làm việc kế tiếp: thứ Sáu khai cho thứ Bảy, thứ Bảy khai cho thứ Hai (bỏ qua Chủ nhật)
const nextWorkDay = d => { const n = addDays(d, 1); return new Date(n + 'T00:00:00Z').getUTCDay() === 0 ? addDays(n, 1) : n; };
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const live = tasks => tasks.filter(t => t && t.status !== 'done' && !t.carried);

// một mục kế hoạch đã xong chưa (đánh dấu tay, hoặc việc / bước gốc đã xong)
function itemDone(it, tasks) {
  if (it.done) return true;
  const t = it.ref && tasks.find(x => x.id === it.ref);
  if (!t) return false;
  if (t.status === 'done') return true;
  if (it.step) { const c = (t.checklist || []).find(c => c && c.t === it.t); return !!(c && c.done); }
  return false;
}
// việc và bước có hạn đúng ngày d
function dueItems(tasks, d, from) {   // việc và bước có hạn trong (from, d]; không có from thì đúng ngày d
  const out = [], hit = x => from ? (x > from && x <= d) : x === d;
  for (const t of live(tasks)) {
    if (hit(t.due)) out.push({ key: 't:' + t.id, t: t.title, ref: t.id, cat: t.category || '', why: 'Hạn công việc ngày mai' });
    (t.checklist || []).forEach((c, i) => { if (c && !c.done && hit(c.due)) out.push({ key: 's:' + t.id + ':' + i, t: c.t, ref: t.id, cat: t.category || '', step: true, parent: t.title, why: 'Hạn bước ngày mai' }); });
  }
  return out;
}
// việc hôm nay: kế hoạch đã khai báo + việc / bước đến hạn hoặc quá hạn
function todayItems(tasks, planToday, T0) {
  const seen = new Set(), out = [];
  ((planToday && planToday.items) || []).forEach(x => { seen.add(x.t); out.push({ kind: 'm', id: x.id, t: x.t, done: itemDone(x, tasks), ref: x.ref, step: x.step, cat: x.cat || ((tasks.find(k => k.id === x.ref) || {}).category) || '' }); });
  for (const t of live(tasks)) {
    if (t.due && t.due <= T0 && !seen.has(t.title)) { seen.add(t.title); out.push({ kind: 't', id: t.id, t: t.title, cat: t.category || '', late: t.due < T0, due: t.due }); }
    (t.checklist || []).forEach((c, i) => { if (c && !c.done && c.due && c.due <= T0 && !seen.has(c.t)) { seen.add(c.t); out.push({ kind: 's', id: t.id, si: i, t: c.t, cat: t.category || '', parent: t.title, late: c.due < T0, due: c.due }); } });
  }
  return out;
}
// kế hoạch ngày mai (bản nháp tự điền): việc chưa xong chuyển sang + việc đến hạn ngày mai + việc đã tự thêm
function tomorrowItems(tasks, planToday, planNext, T0, target) {
  const N = target || nextWorkDay(T0), p = planNext || { items: [], removed: [] }, removed = p.removed || [];
  const seen = new Set((p.items || []).map(x => x.t)), out = [];
  todayItems(tasks, planToday, T0).filter(x => !x.done).forEach(x => {
    const key = 'c:' + x.kind + x.id + (x.si != null ? ':' + x.si : '');
    if (!removed.includes(key) && !seen.has(x.t)) { seen.add(x.t); out.push({ key, id: x.kind === 'm' ? x.id : null, t: x.t, ref: x.ref || (x.kind !== 'm' ? x.id : null), carry: true, cat: x.cat || '', step: x.kind === 's' || !!x.step, parent: x.parent }); }
  });
  dueItems(tasks, N, T0).forEach(x => { if (!removed.includes(x.key) && !seen.has(x.t)) { seen.add(x.t); out.push(Object.assign({ auto: true }, x)); } });
  (p.items || []).forEach(x => out.push({ key: 'm:' + x.id, id: x.id, t: x.t, ref: x.ref, step: x.step, cat: x.cat || '' }));
  return out;
}
// bản nháp thành các mục lưu vào tài liệu kế hoạch
const materialise = items => items.map(x => ({ id: x.id || uid('p'), t: x.t, ref: x.ref || null, step: !!x.step, cat: x.cat || '', done: false }));

module.exports = { nextWorkDay, addDays, dayDiff, uid, itemDone, dueItems, todayItems, tomorrowItems, materialise };
