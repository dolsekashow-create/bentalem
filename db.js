// عميل بسيط بنفس شكل أوامر Supabase المستخدمة في الموقع، لكنه يحفظ على GitHub عبر /api/db
(function () {
  const ENDPOINT = '/api/db';
  const KEY = 'bentalem_session';
  const isAdminPage = /admin/.test(location.pathname);
  let pending = null;

  async function call(options = {}, query = '') {
    const token = sessionStorage.getItem(KEY);
    const r = await fetch(ENDPOINT + query, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(json.error || 'HTTP ' + r.status);
      err.status = r.status;
      if (r.status === 401 && token) {
        sessionStorage.removeItem(KEY);
        window.dispatchEvent(new Event('session-expired'));
      }
      throw err;
    }
    return json;
  }
  const post = body => call({ method: 'POST', body: JSON.stringify(body) });

  // كل الجداول بتيجي في طلب واحد، ولوحة التحكم بتجيب نسخة جديدة بعد كل حفظ
  function loadAllTables() {
    if (!pending) {
      const p = call({}, isAdminPage ? '?admin=1' : '');
      pending = p;
      p.catch(() => { if (pending === p) pending = null; });
    }
    return pending;
  }

  class Query {
    constructor(table) { this.table = table; this.op = 'select'; this.opts = {}; }
    select(_cols, opts) { this.opts = opts || {}; return this; }
    order(col, o) { this.sort = [col, !o || o.ascending !== false]; return this; }
    eq(col, val) { this.filter = [col, val]; return this; }
    single() { this.one = true; return this; }
    insert(values) { this.op = 'insert'; this.values = values; return this; }
    update(values) { this.op = 'update'; this.values = values; return this; }
    upsert(values) { this.op = 'upsert'; this.values = values; return this; }
    delete() { this.op = 'delete'; return this; }

    async run() {
      if (this.op !== 'select') {
        if (this.table === 'registrations' && this.op === 'insert') {
          await post({ action: 'register', values: this.values });
        } else {
          await post({ action: 'write', table: this.table, op: this.op, id: this.filter && this.filter[1], values: this.values });
        }
        pending = null;
        return { data: null, error: null };
      }
      let rows = [...((await loadAllTables())[this.table] || [])];
      if (this.filter) rows = rows.filter(r => String(r[this.filter[0]]) === String(this.filter[1]));
      if (this.sort) {
        const [c, asc] = this.sort;
        rows.sort((a, b) => ((a[c] ?? 0) > (b[c] ?? 0) ? 1 : (a[c] ?? 0) < (b[c] ?? 0) ? -1 : 0) * (asc ? 1 : -1));
      }
      if (this.opts.head) return { data: null, count: rows.length, error: null };
      return { data: this.one ? rows[0] || null : rows, count: rows.length, error: null };
    }
    then(ok, fail) {
      return this.run().catch(error => ({ data: null, count: 0, error })).then(ok, fail);
    }
  }

  // ---------- ضغط الصور ----------
  const toBlob = (canvas, type, q) => new Promise(res => canvas.toBlob(res, type, q));

  async function compressImage(file, maxSide = 800, targetKB = 50) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const w = img.naturalWidth || maxSide, h = img.naturalHeight || maxSide;
      let scale = Math.min(1, maxSide / Math.max(w, h));
      let best = null;
      for (let round = 0; round < 4; round++) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        for (const q of [0.75, 0.6, 0.5, 0.4]) {
          // المتصفحات اللي مش بتدعم WebP بترجّع PNG تلقائيًا
          const blob = await toBlob(canvas, 'image/webp', q);
          if (!blob) throw new Error('تعذر ضغط الصورة');
          if (!best || blob.size < best.size) best = blob;
          if (best.size <= targetKB * 1024) return best;
        }
        scale *= 0.8;
      }
      return best;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function uploadImage(file, maxSide, targetKB) {
    const blob = await compressImage(file, maxSide, targetKB);
    const data = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result.split(',')[1]);
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(blob);
    });
    const ext = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' }[blob.type];
    const { url } = await post({ action: 'upload', ext, data });
    return { url, before: file.size, after: blob.size };
  }

  window.db = {
    from: table => new Query(table),
    compressImage,
    uploadImage,
    async login(password) {
      sessionStorage.removeItem(KEY);
      pending = null;
      sessionStorage.setItem(KEY, (await post({ action: 'login', password })).token);
    },
    logout() { sessionStorage.removeItem(KEY); pending = null; },
  };
})();
