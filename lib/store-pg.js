// Lưu trữ bằng PostgreSQL (Railway: thêm plugin Postgres, biến DATABASE_URL tự có).
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === '0' || /localhost|127\.0\.0\.1|\.railway\.internal/.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false } });
const parent = p => p.split('/').slice(0, -1).join('/');
const q = (t, a) => pool.query(t, a);
const toUser = r => r && { id: r.id, name: r.name, username: r.username, photo: r.photo, role: r.role, dept: r.dept || null, approved: r.approved, created_at: Number(r.created_at) };
module.exports = {
  async init() {
    await q(`CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY, name text, username text, photo text, role text NOT NULL DEFAULT 'member', approved boolean NOT NULL DEFAULT false, created_at bigint NOT NULL)`);
    await q(`ALTER TABLE users ADD COLUMN IF NOT EXISTS dept text`);
    await q(`CREATE TABLE IF NOT EXISTS docs(path text PRIMARY KEY, parent text NOT NULL, data text NOT NULL, updated_at bigint NOT NULL)`);
    await q(`CREATE INDEX IF NOT EXISTS docs_parent ON docs(parent)`);
    await q(`CREATE TABLE IF NOT EXISTS assets(id text PRIMARY KEY, owner text, name text, type text, size integer, data bytea NOT NULL, created_at bigint NOT NULL)`);
  },
  async getUser(id) { return toUser((await q('SELECT * FROM users WHERE id=$1', [id])).rows[0]); },
  async upsertUser(u, approvedOnCreate) {
    const r = await q(`INSERT INTO users(id,name,username,photo,created_at,approved) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name, username=EXCLUDED.username, photo=EXCLUDED.photo RETURNING *`, [u.id, u.name, u.username || null, u.photo || null, Date.now(), !!approvedOnCreate]);
    return toUser(r.rows[0]);
  },
  async setUser(id, patch) {
    const cur = await this.getUser(id); if (!cur) return null; const n = Object.assign({}, cur, patch);
    await q('UPDATE users SET role=$2, approved=$3, dept=$4 WHERE id=$1', [id, n.role, n.approved, n.dept || null]); return n;
  },
  async listUsers() { return (await q('SELECT * FROM users ORDER BY created_at')).rows.map(toUser); },
  async getDoc(p) { const r = (await q('SELECT data FROM docs WHERE path=$1', [p])).rows[0]; return r ? JSON.parse(r.data) : null; },
  async setDoc(p, data) { await q(`INSERT INTO docs(path,parent,data,updated_at) VALUES($1,$2,$3,$4) ON CONFLICT(path) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`, [p, parent(p), JSON.stringify(data), Date.now()]); },
  async delDoc(p) { await q('DELETE FROM docs WHERE path=$1', [p]); },
  async listCol(p) { return (await q('SELECT path,data FROM docs WHERE parent=$1', [p])).rows.map(r => ({ id: r.path.split('/').pop(), data: JSON.parse(r.data) })); },
  async listAllDocs() { return (await q('SELECT path,data FROM docs ORDER BY path')).rows.map(r => ({ path: r.path, data: JSON.parse(r.data) })); },
  async listAssets() { return (await q('SELECT * FROM assets ORDER BY created_at')).rows.map(r => ({ id: r.id, owner: r.owner, name: r.name, type: r.type, size: r.size, buf: r.data })); },
  async putAsset(a) { await q('INSERT INTO assets(id,owner,name,type,size,data,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET owner=EXCLUDED.owner, name=EXCLUDED.name, type=EXCLUDED.type, size=EXCLUDED.size, data=EXCLUDED.data', [a.id, a.owner, a.name, a.type, a.size, a.buf, Date.now()]); },
  async getAsset(id) { const r = (await q('SELECT * FROM assets WHERE id=$1', [id])).rows[0]; return r && { id: r.id, owner: r.owner, name: r.name, type: r.type, size: r.size, buf: r.data }; }
};
