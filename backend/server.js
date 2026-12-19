require('dotenv').config();
const express = require('express'), cors = require('cors'), crypto = require('crypto'), { Pool } = require('pg');
const C = require('./config');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : false
});
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (m) => new HttpError(400, m), conflict = (m) => new HttpError(409, m);

// ---------- auth (HMAC-signed token, stateless) ----------
const hashPw = (pw, salt = crypto.randomBytes(8).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, stored) => hashPw(pw, stored.split(':')[0]) === stored;
const sig = (b) => crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
const sign = (p) => { const b = Buffer.from(JSON.stringify({ ...p, exp: Date.now() + 12 * 36e5 })).toString('base64url'); return b + '.' + sig(b); };
function auth(req, res, next) {
  try {
    const [b, s] = (req.headers.authorization || '').replace('Bearer ', '').split('.');
    if (!b || s !== sig(b)) throw 0;
    const p = JSON.parse(Buffer.from(b, 'base64url'));
    if (p.exp < Date.now()) throw 0;
    req.user = p; next();
  } catch { next(new HttpError(401, 'Please log in')); }
}
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : next(new HttpError(403, 'Admin only'));

// ---------- DB ----------
async function init() {
  await pool.query(`
    create table if not exists tenants(id serial primary key, name text unique not null, role text not null default 'tenant', pw text not null);
    create table if not exists vms(id serial primary key, name text not null, tenant_id int not null references tenants(id), vcpu int not null, ram int not null,
      image text not null, state text not null, host_id int not null, created_at timestamptz default now());
    create table if not exists events(id serial primary key, vm_id int not null references vms(id), type text not null, host_id int, from_host int, detail text, ts timestamptz default now());
    create table if not exists settings(key text primary key, value text not null);`);
  if ((await pool.query('select 1 from tenants limit 1')).rowCount === 0) {
    const ins = 'insert into tenants(name,role,pw) values($1,$2,$3)';
    await pool.query(ins, ['admin', 'admin', hashPw(process.env.ADMIN_PASSWORD || 'admin123')]);
    for (const t of ['class-cse1', 'project-group-a']) await pool.query(ins, [t, 'tenant', hashPw(process.env.DEMO_PASSWORD || 'demo123')]);
  }
}
async function tx(fn) { // one transaction + global advisory lock: placement decisions never race
  const c = await pool.connect();
  try { await c.query('begin'); await c.query('select pg_advisory_xact_lock(42)'); const r = await fn(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}
const getPolicy = async (q) => (await q.query("select value from settings where key='policy'")).rows[0]?.value || C.DEFAULT_POLICY;

// ---------- scheduler (resource pooling + overcommit) ----------
async function hostsState(q) {
  const r = await q.query("select host_id, sum(vcpu)::int cpu, sum(ram)::int ram, count(*)::int n from vms where state='Running' group by host_id");
  return Array.from({ length: C.HOSTS }, (_, i) => {
    const u = r.rows.find((x) => x.host_id === i + 1) || { cpu: 0, ram: 0, n: 0 };
    return { id: i + 1, name: 'host-' + (i + 1), physical: { cores: C.CORES, ram_gb: C.RAM }, virtual: { vcpu: C.VCPU_CAP, ram_gb: C.RAM },
      used: { vcpu: u.cpu, ram_gb: u.ram }, free: { vcpu: C.VCPU_CAP - u.cpu, ram_gb: C.RAM - u.ram }, running_vms: u.n };
  });
}
const fits = (h, v) => h.free.vcpu >= v.vcpu && h.free.ram_gb >= v.ram;
function pick(hs, vm, policy, exclude) {
  const c = hs.filter((h) => h.id !== exclude && fits(h, vm));
  if (!c.length) return null;
  if (policy === 'first-fit') return c[0];
  const left = (h) => (h.free.vcpu - vm.vcpu) / C.VCPU_CAP + (h.free.ram_gb - vm.ram) / C.RAM; // Best-Fit: least leftover
  return c.reduce((a, b) => (left(b) < left(a) ? b : a));
}
function reason(hs, vm) {
  if (!hs.some((h) => h.free.ram_gb >= vm.ram)) return `no host has ${vm.ram} GB free RAM`;
  if (!hs.some((h) => h.free.vcpu >= vm.vcpu)) return `no host has ${vm.vcpu} vCPU free`;
  return `no single host has both ${vm.vcpu} vCPU and ${vm.ram} GB RAM free`;
}
const logEvent = (q, vm, type, host, from, detail) =>
  q.query('insert into events(vm_id,type,host_id,from_host,detail) values($1,$2,$3,$4,$5)', [vm, type, host, from || null, detail || null]);

// ---------- billing (from the event log, Running periods only) ----------
async function bill(tid) {
  const { rows } = await pool.query(`select e.type,e.ts,e.vm_id,v.name,v.vcpu,v.ram from events e join vms v on v.id=e.vm_id
    where v.tenant_id=$1 and e.type in ('CREATE','START','STOP','TERMINATE') order by e.id`, [tid]);
  const open = {}, per = {};
  const close = (r, end) => { const p = (per[r.vm_id] ||= { vm_id: r.vm_id, vm: r.name, vcpu: r.vcpu, ram_gb: r.ram, hours: 0, running: false });
    p.hours += (end - open[r.vm_id]) / 36e5; delete open[r.vm_id]; };
  for (const r of rows) {
    per[r.vm_id] ||= { vm_id: r.vm_id, vm: r.name, vcpu: r.vcpu, ram_gb: r.ram, hours: 0, running: false };
    if (r.type === 'CREATE' || r.type === 'START') open[r.vm_id] = new Date(r.ts).getTime();
    else if (open[r.vm_id] != null) close(r, new Date(r.ts).getTime());
  }
  for (const r of rows) if (open[r.vm_id] != null) { close(r, Date.now()); per[r.vm_id].running = true; }
  const vms = Object.values(per).map((p) => {
    const cpu = p.hours * p.vcpu * C.RATE_VCPU_HOUR, ram = p.hours * p.ram_gb * C.RATE_GB_HOUR;
    return { ...p, hours: +p.hours.toFixed(4), cpu_cost: +cpu.toFixed(4), ram_cost: +ram.toFixed(4), cost: +(cpu + ram).toFixed(4) };
  });
  return { tenant_id: +tid, currency: 'INR', rates: { per_vcpu_hour: C.RATE_VCPU_HOUR, per_gb_hour: C.RATE_GB_HOUR }, vms, total: +vms.reduce((s, v) => s + v.cost, 0).toFixed(4) };
}

// ---------- API ----------
const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));
app.use(express.json());
const h = (f) => (req, res, next) => f(req, res, next).catch(next);

app.get('/health', (req, res) => res.json({ roll_no: process.env.ROLL_NO || '', problem: 1,
  commit: (process.env.RENDER_GIT_COMMIT || process.env.COMMIT_SHA || 'unknown').slice(0, 7) }));

app.post('/api/login', h(async (req, res) => {
  const { username, password } = req.body || {};
  const t = (await pool.query('select * from tenants where name=$1', [username || ''])).rows[0];
  if (!t || !checkPw(password || '', t.pw)) throw new HttpError(401, 'Wrong username or password');
  const user = { id: t.id, name: t.name, role: t.role };
  res.json({ token: sign(user), user });
}));

app.get('/api/config', auth, h(async (req, res) => res.json({
  images: C.IMAGES, policy: await getPolicy(pool),
  params: { hosts: C.HOSTS, cores: C.CORES, ram_gb: C.RAM, overcommit: C.CPU_OVERCOMMIT, vcpu_cap: C.VCPU_CAP, rate_vcpu_hour: C.RATE_VCPU_HOUR, rate_gb_hour: C.RATE_GB_HOUR } })));

app.put('/api/policy', auth, adminOnly, h(async (req, res) => {
  const p = req.body?.policy;
  if (!['best-fit', 'first-fit'].includes(p)) throw bad('policy must be best-fit or first-fit');
  await pool.query("insert into settings(key,value) values('policy',$1) on conflict(key) do update set value=$1", [p]);
  res.json({ policy: p });
}));

app.get('/api/hosts', auth, h(async (req, res) => {
  const hs = await hostsState(pool);
  if (req.user.role === 'admin') {
    const v = (await pool.query("select v.id,v.name,v.vcpu,v.ram,v.state,v.host_id,t.name tenant from vms v join tenants t on t.id=v.tenant_id where v.state<>'Terminated'")).rows;
    hs.forEach((x) => (x.vms = v.filter((m) => m.host_id === x.id)));
  }
  res.json({ policy: await getPolicy(pool), hosts: hs });
}));

app.get('/api/tenants', auth, adminOnly, h(async (req, res) => res.json((await pool.query("select id,name from tenants where role='tenant' order by id")).rows)));
app.post('/api/tenants', auth, adminOnly, h(async (req, res) => {
  const { name, password } = req.body || {};
  if (!name || !password) throw bad('name and password are required');
  try { const r = await pool.query("insert into tenants(name,role,pw) values($1,'tenant',$2) returning id,name", [name, hashPw(password)]); res.status(201).json(r.rows[0]); }
  catch { throw conflict('tenant name already exists'); }
}));
app.get('/api/tenants/:id/bill', auth, h(async (req, res) => {
  if (req.user.role !== 'admin' && +req.params.id !== req.user.id) throw new HttpError(403, 'Not your bill');
  res.json(await bill(req.params.id));
}));

const vmSelect = 'select v.*, t.name tenant from vms v join tenants t on t.id=v.tenant_id';
app.get('/api/vms', auth, h(async (req, res) => {
  const adm = req.user.role === 'admin';
  res.json((await pool.query(`${vmSelect} ${adm ? '' : 'where v.tenant_id=$1'} order by v.id desc`, adm ? [] : [req.user.id])).rows);
}));

app.post('/api/vms', auth, h(async (req, res) => {
  const { name, vcpu, ram, image } = req.body || {};
  const tid = req.user.role === 'admin' ? +req.body.tenant_id : req.user.id;
  if (!name?.trim()) throw bad('VM name is required');
  if (!Number.isInteger(vcpu) || vcpu < 1) throw bad('vCPU must be a whole number of at least 1');
  if (!Number.isInteger(ram) || ram < 1) throw bad('RAM must be a whole number of GB, at least 1');
  if (!C.IMAGES.includes(image)) throw bad('Unknown OS image');
  if (!(await pool.query('select 1 from tenants where id=$1', [tid])).rowCount) throw bad('Choose a valid tenant');
  const vm = await tx(async (q) => {
    const hs = await hostsState(q), host = pick(hs, { vcpu, ram }, await getPolicy(q));
    if (!host) throw conflict('Rejected: ' + reason(hs, { vcpu, ram }));
    const v = (await q.query("insert into vms(name,tenant_id,vcpu,ram,image,state,host_id) values($1,$2,$3,$4,$5,'Running',$6) returning *", [name.trim(), tid, vcpu, ram, image, host.id])).rows[0];
    await logEvent(q, v.id, 'CREATE', host.id, null, `placed on ${host.name} by ${await getPolicy(q)}`);
    return v;
  });
  res.status(201).json(vm);
}));

app.patch('/api/vms/:id', auth, h(async (req, res) => {
  const { action, host_id } = req.body || {};
  const out = await tx(async (q) => {
    const vm = (await q.query('select * from vms where id=$1', [req.params.id])).rows[0];
    if (!vm || (req.user.role !== 'admin' && vm.tenant_id !== req.user.id)) throw new HttpError(404, 'VM not found');
    if (vm.state === 'Terminated') throw conflict('VM is terminated');
    const hs = await hostsState(q);
    if (action === 'stop') {
      if (vm.state !== 'Running') throw conflict('VM is not running');
      await q.query("update vms set state='Stopped' where id=$1", [vm.id]); await logEvent(q, vm.id, 'STOP', vm.host_id);
    } else if (action === 'start') {
      if (vm.state !== 'Stopped') throw conflict('VM is not stopped');
      let target = vm.host_id;
      if (!fits(hs[vm.host_id - 1], vm)) {
        const alt = pick(hs, vm, await getPolicy(q), vm.host_id);
        if (!alt) throw conflict(`Restart rejected: host-${vm.host_id} is full and ${reason(hs, vm)}`);
        target = alt.id;
        await q.query('update vms set host_id=$1 where id=$2', [target, vm.id]);
        await logEvent(q, vm.id, 'MIGRATE', target, vm.host_id, `auto-migrated at restart: host-${vm.host_id} was full`);
      }
      await q.query("update vms set state='Running' where id=$1", [vm.id]); await logEvent(q, vm.id, 'START', target);
    } else if (action === 'migrate') {
      if (req.user.role !== 'admin') throw new HttpError(403, 'Only an admin can migrate VMs');
      if (vm.state !== 'Running') throw conflict('Only a running VM can be live-migrated');
      const t = hs[host_id - 1];
      if (!t) throw bad('Unknown target host');
      if (t.id === vm.host_id) throw bad('VM is already on that host');
      if (!fits(t, vm)) throw conflict(`Migration rejected: ${t.name} has only ${t.free.vcpu} vCPU and ${t.free.ram_gb} GB RAM free, VM needs ${vm.vcpu} vCPU and ${vm.ram} GB`);
      await q.query('update vms set host_id=$1 where id=$2', [t.id, vm.id]);
      await logEvent(q, vm.id, 'MIGRATE', t.id, vm.host_id, `live-migrated host-${vm.host_id} to ${t.name}`);
    } else if (action === 'terminate') {
      await q.query("update vms set state='Terminated' where id=$1", [vm.id]); await logEvent(q, vm.id, 'TERMINATE', vm.host_id);
    } else throw bad('action must be start, stop, migrate or terminate');
    return (await q.query('select * from vms where id=$1', [vm.id])).rows[0];
  });
  res.json(out);
}));

app.get('/api/events', auth, h(async (req, res) => {
  const adm = req.user.role === 'admin';
  res.json((await pool.query(`select e.id,e.ts,e.type,e.host_id,e.from_host,e.detail,v.name vm,t.name tenant from events e join vms v on v.id=e.vm_id
    join tenants t on t.id=v.tenant_id ${adm ? '' : 'where v.tenant_id=$1'} order by e.id desc limit 100`, adm ? [] : [req.user.id])).rows);
}));

app.use((e, req, res, next) => { if (!e.status) console.error(e); res.status(e.status || 500).json({ error: e.status ? e.message : 'Internal server error' }); });

const port = process.env.PORT || 3000;
init().then(() => app.listen(port, () => console.log('NimbusLab API on ' + port))).catch((e) => { console.error('DB init failed', e.message); process.exit(1); });
