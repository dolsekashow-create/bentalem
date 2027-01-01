// بِنتعلّم — GitHub كقاعدة بيانات.
// المتغيرات المطلوبة في Vercel:
//   GITHUB_TOKEN    مفتاح Fine-grained على ريبو البيانات فقط (Contents: Read and write)
//   ADMIN_PASSWORD  كلمة مرور لوحة التحكم (12 حرفًا على الأقل)
//   DATA_REPO       اختياري، الافتراضي dolsekashow-create/bentalem-data
const crypto = require('crypto');

const API = process.env.GITHUB_API || 'https://api.github.com';
const REPO = process.env.DATA_REPO || 'dolsekashow-create/bentalem-data';
const TABLES = ['hero_slides', 'axes', 'courses', 'training', 'videos', 'programs', 'partners', 'site_stats', 'site_settings'];
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_IMAGE = 2 * 1024 * 1024;
const MIME = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- GitHub ----------
async function gh(path, options = {}) {
  return fetch(`${API}/repos/${REPO}/${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'content-admin',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    cache: 'no-store',
  });
}

async function readFile(path) {
  const r = await gh(`contents/${path}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, `GitHub read failed (${r.status})`);
  let file = await r.json();
  const sha = file.sha;
  if (file.encoding !== 'base64') { // الملفات الأكبر من 1MB
    const b = await gh(`git/blobs/${sha}`);
    if (!b.ok) throw new HttpError(502, `GitHub read failed (${b.status})`);
    file = await b.json();
  }
  return { sha, buffer: Buffer.from(file.content, 'base64') };
}

function writeFile(path, buffer, message, sha) {
  return gh(`contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: buffer.toString('base64'), ...(sha ? { sha } : {}) }),
  });
}

async function readJson(path) {
  const f = await readFile(path);
  return { sha: f && f.sha, data: f ? JSON.parse(f.buffer.toString('utf8')) : {} };
}

// قراءة ثم تعديل ثم حفظ، مع إعادة المحاولة لو حصل تعديل تاني في نفس اللحظة
async function updateJson(path, message, change) {
  for (let i = 0; i < 5; i++) {
    const { sha, data } = await readJson(path);
    const result = change(data);
    const r = await writeFile(path, Buffer.from(JSON.stringify(data, null, 2)), message, sha);
    if (r.ok) return result;
    if (r.status !== 409 && r.status !== 422) throw new HttpError(502, `GitHub write failed (${r.status})`);
    await new Promise(res => setTimeout(res, 150 * (i + 1) + Math.random() * 200));
  }
  throw new HttpError(409, 'Busy, try again');
}

// ---------- الدخول ----------
function sign(text) {
  return crypto.createHmac('sha256', `${process.env.ADMIN_PASSWORD}|${process.env.GITHUB_TOKEN}`).update(text).digest('hex');
}
function same(a, b) {
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
function isAdmin(req) {
  const [exp, sig] = String(req.headers.authorization || '').replace(/^Bearer /, '').split('.');
  return Boolean(exp && sig && Number(exp) > Date.now() && same(sig, sign(exp)));
}

// ---------- العمليات ----------
function applyWrite(rows, { op, id, values }) {
  const now = new Date().toISOString();
  const clean = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (/^[a-z_]{1,40}$/.test(k) && !['id', 'created_at'].includes(k)) clean[k] = v;
  }
  if (op === 'insert') {
    const nextId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    rows.push({ id: nextId, ...clean, created_at: now });
  } else if (op === 'upsert') {
    const row = rows.find(r => r.id === 1);
    if (row) Object.assign(row, clean); else rows.push({ id: 1, ...clean });
  } else {
    const i = rows.findIndex(r => String(r.id) === String(id));
    if (i < 0) throw new HttpError(404, 'Row not found');
    if (op === 'update') Object.assign(rows[i], clean);
    else if (op === 'delete') rows.splice(i, 1);
    else throw new HttpError(400, 'Unknown operation');
  }
}

async function register(body) {
  const text = (v, max) => String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, max);
  const v = body.values || {};
  const row = {
    name: text(v.name, 120), phone: text(v.phone, 40), email: text(v.email, 160),
    type: text(v.type, 40), field: text(v.field, 120), note: text(v.note, 1000),
  };
  if (!row.name || !row.phone || !row.type) throw new HttpError(400, 'Missing fields');
  await updateJson('registrations.json', 'New registration', d => {
    d.registrations = d.registrations || [];
    applyWrite(d.registrations, { op: 'insert', values: row });
  });
}

async function handle(req, res) {
  if (!process.env.GITHUB_TOKEN || String(process.env.ADMIN_PASSWORD || '').length < 12) {
    throw new HttpError(503, 'Server is not configured');
  }

  if (req.method === 'GET') {
    const img = req.query.img;
    if (img) {
      const m = /^[a-z0-9_]{5,60}\.(webp|jpg|png)$/.exec(String(img));
      const f = m && await readFile(`uploads/${img}`);
      if (!f) throw new HttpError(404, 'Not found');
      res.setHeader('Content-Type', MIME[m[1]]);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
      return res.status(200).send(f.buffer);
    }
    const admin = isAdmin(req);
    if (req.query.admin && !admin) throw new HttpError(401, 'Login required');
    const { data } = await readJson('content.json');
    const out = {};
    for (const t of TABLES) out[t] = data[t] || [];
    if (admin) out.registrations = (await readJson('registrations.json')).data.registrations || [];
    res.setHeader('Cache-Control', admin ? 'private, no-store' : 'public, max-age=0, s-maxage=15');
    return res.status(200).json(out);
  }

  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  if (body.action === 'login') {
    if (!same(body.password || '', process.env.ADMIN_PASSWORD)) {
      await new Promise(r => setTimeout(r, 1000));
      throw new HttpError(401, 'Wrong password');
    }
    const exp = String(Date.now() + SESSION_MS);
    return res.status(200).json({ token: `${exp}.${sign(exp)}` });
  }
  if (body.action === 'register') {
    await register(body);
    return res.status(200).json({ ok: true });
  }

  if (!isAdmin(req)) throw new HttpError(401, 'Login required');

  if (body.action === 'upload') {
    const buffer = Buffer.from(String(body.data || ''), 'base64');
    if (!MIME[body.ext] || !buffer.length || buffer.length > MAX_IMAGE) throw new HttpError(400, 'Invalid image');
    const name = `${Date.now()}_${crypto.randomBytes(5).toString('hex')}.${body.ext}`;
    // رفع صورتين في نفس اللحظة ممكن يرجّع 409 من GitHub
    for (let i = 0; i < 4; i++) {
      const r = await writeFile(`uploads/${name}`, buffer, 'Upload image');
      if (r.ok) return res.status(200).json({ url: `/api/db?img=${name}` });
      if (r.status !== 409) throw new HttpError(502, `GitHub write failed (${r.status})`);
      await new Promise(x => setTimeout(x, 300 * (i + 1)));
    }
    throw new HttpError(409, 'Busy, try again');
  }

  if (body.action === 'write') {
    const isReg = body.table === 'registrations';
    if (!isReg && !TABLES.includes(body.table)) throw new HttpError(400, 'Unknown table');
    if (isReg && body.op !== 'delete') throw new HttpError(400, 'Unknown operation');
    await updateJson(isReg ? 'registrations.json' : 'content.json', `${body.op} ${body.table}`, d => {
      d[body.table] = d[body.table] || [];
      applyWrite(d[body.table], body);
    });
    return res.status(200).json({ ok: true });
  }
  throw new HttpError(400, 'Unknown action');
}

module.exports = async (req, res) => {
  try {
    await handle(req, res);
  } catch (e) {
    if (!e.status) console.error(e);
    res.setHeader('Cache-Control', 'no-store');
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error' });
  }
};
