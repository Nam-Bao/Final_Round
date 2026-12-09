// NHẬT KÝ THAO TÁC: ai làm gì, lúc nào, sửa trường nào từ giá trị nào sang giá trị nào.
// (File giống nhau ở service-identity, service-booking, service-commerce, service-media, service-ai-analysis.)
// - middleware(): ghi mọi request thay đổi dữ liệu (POST / PUT / PATCH / DELETE) đã thành công của người dùng,
//   thêm lần đăng nhập (cả thất bại). Request của hệ thống / webhook / khách vãng lai chỉ ghi khi thật sự đổi dữ liệu.
// - trackSequelize(): hook của mọi model gom các bản ghi bị thêm / sửa / xóa trong request đó (giá trị trước -> sau).
// - Mỗi service lưu nhật ký vào DB của mình (bảng AuditLogs / collection auditlogs); không có API sửa / xóa,
//   bảng Postgres còn có trigger chặn UPDATE / DELETE. Trang quản trị gộp nhật ký của 5 service để xem.
// - Không lưu mật khẩu, token, mã OTP, mã liên kết, dữ liệu khuôn mặt; chuỗi dài bị cắt.
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SENSITIVE = /pass|token|secret|otp|descriptor|signature|api_?key|claim_code/i;
const SENSITIVE_FIELDS = new Set(['WalkInClaim.code']);
const SKIP_FIELDS = new Set(['createdAt', 'updatedAt']);
const MAX_STR = 200;
const MAX_CHANGES = 40;
const MAX_FIELDS = 25;
const BULK_ROWS = 20;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Cắt gọn giá trị để lưu: chuỗi tối đa 200 ký tự, object / mảng thành JSON rồi cắt
const short = (v) => {
  if (v === null || v === undefined) return v ?? null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && typeof v.toJSON === 'function' && !(Array.isArray(v))) v = v.toJSON();
  if (typeof v === 'object') v = JSON.stringify(v);
  if (typeof v === 'string' && v.length > MAX_STR) return `${v.slice(0, MAX_STR)}…`;
  return v;
};

// Nội dung request: bỏ trường nhạy cảm, cắt chuỗi dài, tối đa 2 tầng
const cleanBody = (obj, depth = 0) => {
  if (obj === null || typeof obj !== 'object') return short(obj);
  if (Array.isArray(obj)) return obj.length > 20 ? `[${obj.length} mục]` : obj.map((x) => (depth >= 2 ? short(x) : cleanBody(x, depth + 1)));
  const out = {};
  for (const [k, v] of Object.entries(obj).slice(0, 40)) {
    if (SENSITIVE.test(k)) { out[k] = '***'; continue; }
    out[k] = depth >= 2 ? short(v) : cleanBody(v, depth + 1);
  }
  return out;
};

const fieldValue = (model, field, v) => (SENSITIVE.test(field) || SENSITIVE_FIELDS.has(`${model}.${field}`) ? '***' : short(v));

// Đường dẫn chuẩn hóa để tra nhãn thao tác: /appointments/<uuid>/cancel => /appointments/:id/cancel
const normalizePath = (url, stripPrefix) => {
  let p = String(url || '').split('?')[0];
  if (stripPrefix && p.startsWith(stripPrefix)) p = p.slice(stripPrefix.length) || '/';
  return p.replace(new RegExp(UUID_RE.source, 'gi'), ':id').replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id');
};

const labelOf = (labels, method, pattern) => {
  const key = `${method} ${pattern}`;
  if (labels[key]) return labels[key];
  const hit = Object.entries(labels).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)));
  return hit ? hit[1] : null;
};

// Ai thực hiện: người dùng đăng nhập, token hệ thống, webhook (SePay / GHN), máy chấm công, khách vãng lai
const actorOf = (req, res) => {
  const u = res.locals.auditActor || req.user;
  if (u?.sys === true) return { type: 'SYSTEM', id: null, role: null };
  if (u?.id) return { type: 'USER', id: String(u.id), role: u.role || null };
  if (/webhook/i.test(req.originalUrl)) return { type: 'WEBHOOK', id: null, role: /sepay/i.test(req.originalUrl) ? 'SEPAY' : /ghn/i.test(req.originalUrl) ? 'GHN' : null };
  if (req.kiosk || /\/kiosk/.test(req.originalUrl)) return { type: 'KIOSK', id: null, role: null };
  return { type: 'ANON', id: null, role: null };
};

// options: { service, write(row), labels: { 'PUT /appointments/:id/cancel': 'Hủy lịch hẹn', 'POST /faces/*': ... },
//            skip: [RegExp trên đường dẫn chuẩn hóa], stripPrefix: '/api/commerce', loginPath: '/auth/login',
//            onlyLabeled: true => ghi theo danh sách nhãn (DB không bắt được thay đổi, VD MongoDB);
//            mặc định ghi khi request thật sự thêm / sửa / xóa dữ liệu (bỏ qua POST chỉ để tính toán, xem trước) }
const middleware = ({ service, write, labels = {}, skip = [], stripPrefix = null, loginPath = null, onlyLabeled = false }) => (req, res, next) => {
  if (!WRITE_METHODS.has(req.method)) return next();
  const store = { changes: [] };
  const at = new Date();
  res.on('finish', () => {
    try {
      const pattern = normalizePath(req.originalUrl, stripPrefix);
      if (skip.some((re) => re.test(pattern))) return;
      const isLogin = loginPath && pattern === loginPath;
      const ok = res.statusCode < 400;
      if (!ok && !isLogin) return; // thao tác bị từ chối không làm đổi dữ liệu
      const actor = actorOf(req, res);
      const label = labelOf(labels, req.method, pattern);
      if (!isLogin) {
        if (onlyLabeled ? !label || actor.type === 'ANON' : !store.changes.length) return;
      }
      const action = isLogin ? (ok ? 'Đăng nhập' : 'Đăng nhập thất bại') : (label || `${req.method} ${pattern}`);
      const resourceId = (String(req.originalUrl).match(UUID_RE) || [])[0] || store.changes.find((c) => c.id)?.id || null;
      Promise.resolve(write({
        at, service, action, method: req.method, path: pattern, status: res.statusCode,
        actor_type: actor.type, actor_id: actor.id, actor_role: actor.role,
        resource_id: resourceId ? String(resourceId).slice(0, 60) : null,
        ip: String(req.ip || '').replace(/^::ffff:/, '').slice(0, 60) || null,
        request: req.body && typeof req.body === 'object' && Object.keys(req.body).length ? cleanBody(req.body) : null,
        changes: store.changes.length ? store.changes.slice(0, MAX_CHANGES) : null,
      })).catch((e) => console.warn('[AUDIT] Không ghi được nhật ký:', e.message));
    } catch (e) { console.warn('[AUDIT] Lỗi ghi nhật ký:', e.message); }
  });
  als.run(store, next);
};

// Gom thay đổi dữ liệu của request đang chạy (chỉ khi có request; job chạy nền không ghi)
const record = (entry) => { const s = als.getStore(); if (s && s.changes.length < MAX_CHANGES) s.changes.push(entry); };

const trackSequelize = (sequelize, { exclude = [] } = {}) => {
  const skipModel = (name) => name === 'AuditLog' || exclude.includes(name);
  const pk = (inst) => (inst.id !== undefined ? String(inst.id) : null);
  sequelize.addHook('afterCreate', (inst) => {
    const model = inst.constructor.name;
    if (skipModel(model)) return;
    const values = {};
    for (const [f, v] of Object.entries(inst.dataValues || {}).slice(0, MAX_FIELDS)) {
      if (SKIP_FIELDS.has(f) || f === 'id' || v === null || v === undefined) continue;
      values[f] = fieldValue(model, f, v);
    }
    record({ op: 'create', model, id: pk(inst), values });
  });
  sequelize.addHook('afterUpdate', (inst) => {
    const model = inst.constructor.name;
    if (skipModel(model)) return;
    const fields = (inst.changed() || []).filter((f) => !SKIP_FIELDS.has(f));
    if (!fields.length) return;
    const diff = {};
    for (const f of fields.slice(0, MAX_FIELDS)) {
      const before = inst.previous(f);
      const after = inst.get(f);
      if (same(before, after)) continue;
      diff[f] = [fieldValue(model, f, before), fieldValue(model, f, after)];
    }
    if (Object.keys(diff).length) record({ op: 'update', model, id: pk(inst), diff });
  });
  sequelize.addHook('afterDestroy', (inst) => {
    const model = inst.constructor.name;
    if (!skipModel(model)) record({ op: 'delete', model, id: pk(inst) });
  });
  // Model.update(..., { where }): đọc các dòng bị ảnh hưởng trước và sau khi cập nhật (tối đa 20 dòng) để ghi đúng
  // giá trị trước -> sau (kể cả khi đặt bằng biểu thức như stock - 1); nhiều hơn thì ghi gộp điều kiện + giá trị mới.
  const bulkFields = (options) => {
    const M = options.model;
    return [...new Set(options.fields || Object.keys(options.attributes || {}))].filter((f) => !SKIP_FIELDS.has(f) && M.rawAttributes[f]).slice(0, MAX_FIELDS);
  };
  const readRows = (options, fields, where) => {
    const M = options.model;
    return M.findAll({ where, attributes: [...new Set([M.primaryKeyAttribute, ...fields])], transaction: options.transaction, raw: true, limit: BULK_ROWS + 1, hooks: false });
  };
  sequelize.addHook('beforeBulkUpdate', async (options) => {
    const model = options.model?.name;
    if (!als.getStore() || !model || skipModel(model) || options.individualHooks || !options.model.primaryKeyAttribute) return;
    const fields = bulkFields(options);
    if (!fields.length) return;
    try { options.auditBefore = { fields, rows: await readRows(options, fields, options.where) }; } catch { /* không đọc được thì ghi gộp */ }
  });
  sequelize.addHook('afterBulkUpdate', async (options) => {
    const model = options.model?.name;
    if (!als.getStore() || !model || skipModel(model) || options.individualHooks) return;
    const prev = options.auditBefore;
    if (prev && prev.rows.length <= BULK_ROWS) {
      if (!prev.rows.length) return; // không dòng nào khớp điều kiện => không đổi gì
      const pkName = options.model.primaryKeyAttribute;
      let after = [];
      try { after = await readRows(options, prev.fields, { [pkName]: prev.rows.map((r) => r[pkName]) }); } catch { /* bỏ qua */ }
      const byId = new Map(after.map((r) => [String(r[pkName]), r]));
      for (const before of prev.rows) {
        const now = byId.get(String(before[pkName]));
        if (!now) continue;
        const diff = {};
        for (const f of prev.fields) if (!same(before[f], now[f])) diff[f] = [fieldValue(model, f, before[f]), fieldValue(model, f, now[f])];
        if (Object.keys(diff).length) record({ op: 'update', model, id: String(before[pkName]), diff });
      }
      return;
    }
    const set = {};
    for (const f of bulkFields(options)) set[f] = fieldValue(model, f, options.attributes?.[f]);
    if (Object.keys(set).length) record({ op: 'bulk-update', model, where: short(options.where), set, rows: prev ? `hơn ${BULK_ROWS}` : undefined });
  });
  sequelize.addHook('beforeBulkDestroy', async (options) => {
    const model = options.model?.name;
    if (!als.getStore() || !model || skipModel(model) || options.individualHooks || !options.model.primaryKeyAttribute) return;
    try { options.auditBefore = { rows: await readRows(options, [], options.where) }; } catch { /* bỏ qua */ }
  });
  sequelize.addHook('afterBulkDestroy', (options) => {
    const model = options.model?.name;
    if (!als.getStore() || !model || skipModel(model) || options.individualHooks) return;
    const rows = options.auditBefore?.rows;
    if (rows && rows.length <= BULK_ROWS) {
      const pkName = options.model.primaryKeyAttribute;
      for (const r of rows) record({ op: 'delete', model, id: String(r[pkName]) });
      return;
    }
    record({ op: 'bulk-delete', model, where: short(options.where) });
  });
};

// So sánh giá trị trước / sau: số thập phân '150000.00' = 150000, ngày so theo thời điểm
const same = (a, b) => {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  if (!Number.isNaN(Number(a)) && !Number.isNaN(Number(b)) && String(a).trim() !== '' && String(b).trim() !== '') return Number(a) === Number(b);
  return String(a) === String(b);
};

// ===== Lưu trữ =====
// Postgres (Sequelize): bảng AuditLogs + trigger chặn sửa / xóa
const sequelizeStore = (sequelize, DataTypes) => {
  const AuditLog = sequelize.define('AuditLog', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    at: { type: DataTypes.DATE, allowNull: false },
    service: { type: DataTypes.STRING(20), allowNull: false },
    action: { type: DataTypes.STRING(200), allowNull: false },
    method: { type: DataTypes.STRING(8) },
    path: { type: DataTypes.STRING(300) },
    status: { type: DataTypes.INTEGER },
    actor_type: { type: DataTypes.STRING(10) },
    actor_id: { type: DataTypes.UUID },
    actor_role: { type: DataTypes.STRING(20) },
    resource_id: { type: DataTypes.STRING(60) },
    ip: { type: DataTypes.STRING(60) },
    request: { type: DataTypes.JSONB },
    changes: { type: DataTypes.JSONB },
  }, { updatedAt: false, indexes: [{ fields: ['at'] }, { fields: ['actor_id'] }, { fields: ['resource_id'] }] });
  // Gọi sau sequelize.sync(): nhật ký chỉ được thêm, không sửa / xóa được kể cả bằng SQL
  const protect = () => sequelize.query(`
    CREATE OR REPLACE FUNCTION audit_logs_readonly() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'Nhật ký thao tác không được sửa hoặc xóa'; END; $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS audit_logs_readonly ON "AuditLogs";
    CREATE TRIGGER audit_logs_readonly BEFORE UPDATE OR DELETE ON "AuditLogs" FOR EACH ROW EXECUTE FUNCTION audit_logs_readonly();
  `).catch((e) => console.warn('[AUDIT] Không tạo được trigger chỉ-đọc:', e.message));
  const write = (row) => AuditLog.create(row, { hooks: false });
  const list = async (q) => {
    const { Op } = require('sequelize');
    const where = { at: { [Op.gte]: q.from, [Op.lt]: q.to } };
    if (q.before) where.at[Op.lt] = q.before < q.to ? q.before : q.to;
    if (q.actor_id) where.actor_id = q.actor_id;
    if (q.resource_id) where.resource_id = q.resource_id;
    if (q.staff_only) where.actor_role = { [Op.notIn]: ['CUSTOMER'] };
    if (q.text) {
      const like = { [Op.iLike]: `%${q.text.replace(/[%_\\]/g, '\\$&')}%` };
      where[Op.or] = [{ action: like }, { path: like }];
    }
    return AuditLog.findAll({ where, order: [['at', 'DESC']], limit: q.limit, raw: true });
  };
  return { AuditLog, write, list, protect };
};

// MongoDB (Mongoose): collection auditlogs; không có API sửa / xóa
const mongooseStore = (mongoose) => {
  const schema = new mongoose.Schema({
    at: { type: Date, required: true, index: true }, service: String, action: String, method: String, path: String, status: Number,
    actor_type: String, actor_id: { type: String, index: true }, actor_role: String, resource_id: { type: String, index: true }, ip: String,
    request: mongoose.Schema.Types.Mixed, changes: mongoose.Schema.Types.Mixed,
  }, { versionKey: false });
  const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', schema);
  const write = (row) => AuditLog.create(row);
  const list = async (q) => {
    const where = { at: { $gte: q.from, $lt: q.before && q.before < q.to ? q.before : q.to } };
    if (q.actor_id) where.actor_id = q.actor_id;
    if (q.resource_id) where.resource_id = q.resource_id;
    if (q.staff_only) where.actor_role = { $nin: ['CUSTOMER'] };
    if (q.text) { const re = new RegExp(q.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); where.$or = [{ action: re }, { path: re }]; }
    const rows = await AuditLog.find(where).sort({ at: -1 }).limit(q.limit).lean();
    return rows.map(({ _id, ...r }) => ({ id: String(_id), ...r }));
  };
  return { AuditLog, write, list, protect: async () => {} };
};

// GET /audit-logs?from=&to=&before=&actor_id=&resource_id=&q=&staff_only=1&limit= — chỉ quản lý / quản trị
const router = (express, store, guard) => {
  const r = express.Router();
  r.get('/', ...guard, async (req, res) => {
    try {
      const day = 24 * 3600 * 1000;
      const to = req.query.to ? new Date(req.query.to) : new Date(Date.now() + 60000);
      const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 7 * day);
      const before = req.query.before ? new Date(req.query.before) : null;
      if ([from, to].some((d) => Number.isNaN(d.getTime())) || (before && Number.isNaN(before.getTime()))) return res.status(400).json({ message: 'Khoảng thời gian không hợp lệ' });
      const id = (v) => (UUID_RE.test(String(v || '')) ? String(v).match(UUID_RE)[0] : null);
      const rows = await store.list({
        from, to, before, actor_id: id(req.query.actor_id), resource_id: req.query.resource_id ? String(req.query.resource_id).slice(0, 60) : null,
        text: String(req.query.q || '').trim().slice(0, 100) || null, staff_only: req.query.staff_only === '1',
        limit: Math.min(Math.max(Number(req.query.limit) || 200, 1), 500),
      });
      res.json({ data: rows });
    } catch (e) { res.status(500).json({ message: 'Lỗi đọc nhật ký', error: e.message }); }
  });
  return r;
};

module.exports = { middleware, trackSequelize, sequelizeStore, mongooseStore, router, normalizePath, cleanBody };
