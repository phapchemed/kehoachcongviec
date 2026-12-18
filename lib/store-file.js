// Lưu trữ bằng tệp JSON – dùng khi chạy thử hoặc không có DATABASE_URL.
// Trên Railway hãy gắn Volume vào DATA_DIR hoặc dùng Postgres (DATABASE_URL).
const fs = require('fs'), path = require('path');
const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'data.json');
let db = { users: {}, docs: {}, assets: {} };
let timer = null;
const flush = () => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(db)); fs.renameSync(FILE + '.tmp', FILE); };
const later = () => { clearTimeout(timer); timer = setTimeout(flush, 300); };
const parent = p => p.split('/').slice(0, -1).join('/');
module.exports = {
  async init() { fs.mkdirSync(path.join(DIR, 'assets'), { recursive: true }); if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8')); },
  async getUser(id) { return db.users[id] || null; },
  async upsertUser(u, approvedOnCreate) { const o = db.users[u.id]; db.users[u.id] = o ? Object.assign(o, u) : Object.assign({ role: 'member', approved: !!approvedOnCreate, created_at: Date.now() }, u); later(); return db.users[u.id]; },
  async setUser(id, patch) { if (!db.users[id]) return null; Object.assign(db.users[id], patch); later(); return db.users[id]; },
  async listUsers() { return Object.values(db.users); },
  async getDoc(p) { return db.docs[p] ? db.docs[p].data : null; },
  async setDoc(p, data) { db.docs[p] = { data, parent: parent(p) }; later(); },
  async delDoc(p) { delete db.docs[p]; later(); },
  async listCol(p) { return Object.entries(db.docs).filter(([, v]) => v.parent === p).map(([k, v]) => ({ id: k.split('/').pop(), data: v.data })); },
  async listAllDocs() { return Object.entries(db.docs).map(([path, v]) => ({ path, data: v.data })); },
  async listAssets() { return Object.values(db.assets).map(m => Object.assign({}, m, { buf: fs.readFileSync(path.join(DIR, 'assets', m.id)) })); },
  async putAsset(a) { fs.writeFileSync(path.join(DIR, 'assets', a.id), a.buf); const { buf, ...meta } = a; db.assets[a.id] = meta; later(); },
  async getAsset(id) { const m = db.assets[id]; if (!m) return null; return Object.assign({}, m, { buf: fs.readFileSync(path.join(DIR, 'assets', id)) }); }
};
