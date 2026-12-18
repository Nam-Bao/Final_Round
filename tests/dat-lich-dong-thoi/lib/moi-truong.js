// Môi trường test: CSDL bản sao *_e2e + các service chạy ở cổng 500x. CSDL thật chỉ bị ĐỌC (pg_dump).
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DIR = path.resolve(__dirname, '..');
const OUT = path.join(DIR, 'ket-qua');
const LOCK_LOG = path.join(OUT, 'lock_log.jsonl');
const GATEWAY = 'http://localhost:5000/api';
const PASS = 'E2eTest123!'; // mật khẩu test, chỉ đặt trên CSDL bản sao

const DBS = [
  { name: 'identity', container: 'o2o_db_identity', src: 'identity_db', dst: 'identity_e2e' },
  { name: 'booking', container: 'o2o_db_booking', src: 'booking_db', dst: 'booking_e2e' },
  { name: 'commerce', container: 'o2o_db_commerce', src: 'commerce_db', dst: 'commerce_e2e' },
];
const SERVICES = [
  { name: 'identity', dir: 'service-identity', port: 5001, db: 'identity_e2e' },
  { name: 'booking', dir: 'service-booking', port: 5002, db: 'booking_e2e', lockClock: true },
  { name: 'commerce', dir: 'service-commerce', port: 5003, db: 'commerce_e2e' },
  { name: 'gateway', dir: 'api-gateway', port: 5000 },
];

const docker = (args, opts = {}) => execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString().trim();
// Chạy SQL trên CSDL BẢN SAO (identity_e2e / booking_e2e / commerce_e2e)
const sql = (db, q) => docker(['exec', `o2o_db_${db}`, 'psql', '-U', 'postgres', '-d', `${db}_e2e`, '-tAc', q]);

const portBusy = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});
const waitPort = async (port, ms = 90000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await portBusy(port)) return true; await new Promise((r) => setTimeout(r, 500)); }
  return false;
};

const kiemTra = async () => {
  const running = docker(['ps', '--format', '{{.Names}}']).split('\n');
  const missing = DBS.filter((d) => !running.includes(d.container)).map((d) => d.container);
  if (missing.length) throw new Error(`Chưa chạy container CSDL: ${missing.join(', ')} (mở Docker Desktop, docker compose up -d)`);
  for (const s of SERVICES) if (await portBusy(s.port)) throw new Error(`Cổng ${s.port} đang bận (có thể lần chạy trước chưa tắt). Tắt tiến trình đó rồi chạy lại.`);
  for (const s of SERVICES) if (!fs.existsSync(path.join(ROOT, s.dir, 'node_modules'))) throw new Error(`Thiếu ${s.dir}/node_modules, chạy npm install trong ${s.dir}`);
};

const saoChepDb = () => {
  for (const d of DBS) {
    process.stdout.write(`  Sao chép ${d.src} -> ${d.dst} ... `);
    docker(['exec', d.container, 'psql', '-U', 'postgres', '-c', `DROP DATABASE IF EXISTS ${d.dst} WITH (FORCE)`, '-c', `CREATE DATABASE ${d.dst}`]);
    docker(['exec', d.container, 'sh', '-c', `pg_dump -U postgres ${d.src} | psql -q -U postgres -d ${d.dst} > /dev/null`]);
    console.log('xong');
  }
  // Bản sao luôn có unique index chống trùng giờ như sau khi chạy script devops (CSDL thật có thể chưa chạy)
  process.stdout.write('  Áp devops/sql/lich-kham-khong-trung-gio.sql lên booking_e2e ... ');
  apDungIndexLich();
  console.log('xong');
};
const SQL_INDEX_LICH = path.join(ROOT, 'devops', 'sql', 'lich-kham-khong-trung-gio.sql');
const apDungIndexLich = () => {
  docker(['cp', SQL_INDEX_LICH, 'o2o_db_booking:/tmp/e2e_lich.sql']);
  docker(['exec', 'o2o_db_booking', 'psql', '-q', '-U', 'postgres', '-d', 'booking_e2e', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/e2e_lich.sql']);
};

// "Khóa tay" như người dùng làm trong pgAdmin: 1 phiên psql riêng (application_name = khoa-tay) giữ pg_advisory_lock
// (khóa theo PHIÊN, không tự nhả) trên CSDL bản sao. Trả về khi khóa đã được cấp.
const khoaTay = async (key) => {
  const child = spawn('docker', ['exec', '-e', 'PGAPPNAME=khoa-tay', 'o2o_db_booking', 'psql', '-U', 'postgres', '-d', 'booking_e2e',
    '-c', `SELECT pg_advisory_lock(hashtext('${key}'))`, '-c', 'SELECT pg_sleep(300)'], { stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  for (let i = 0; i < 40; i++) {
    const ok = sql('booking', `SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype = 'advisory' AND l.granted AND a.application_name = 'khoa-tay'`);
    if (ok === '1') return child;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Không tạo được khóa tay trên booking_e2e');
};
// Nhả khóa tay: cắt phiên giữ khóa (khóa theo phiên tự nhả khi phiên đóng)
const nhaKhoaTay = () => sql('booking', `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = 'khoa-tay'`);
const xoaDb = () => {
  // WITH (FORCE): cắt các phiên còn nối vào bản sao (vd khóa tay chưa nhả) rồi mới xóa
  for (const d of DBS) { try { docker(['exec', d.container, 'psql', '-U', 'postgres', '-c', `DROP DATABASE IF EXISTS ${d.dst} WITH (FORCE)`]); } catch { /* bỏ qua */ } }
};

const children = [];
const batService = async () => {
  fs.mkdirSync(path.join(OUT, 'logs'), { recursive: true });
  fs.writeFileSync(LOCK_LOG, '');
  fs.writeFileSync(path.join(OUT, 'logs', 'goi-noi-bo-loi.jsonl'), '');
  for (const s of SERVICES) {
    const req = [path.join(__dirname, 'preload-e2e.js'), ...(s.lockClock ? [path.join(__dirname, 'preload-dong-ho-khoa.js')] : [])];
    const env = {
      ...process.env,
      // dấu "\" trong NODE_OPTIONS bị hiểu là ký tự thoát => đổi đường dẫn Windows sang "/"
      NODE_OPTIONS: req.map((r) => `--require "${r.replace(/\\/g, '/')}"`).join(' '),
      PORT: String(s.port - 1000), // cổng gốc 400x, preload-e2e dời sang 500x
      MAIL_MODE: 'log',
      E2E_AXIOS_LOG: path.join(OUT, 'logs', 'goi-noi-bo-loi.jsonl'),
      ...(s.db ? { DB_NAME: s.db } : {}),
      ...(s.lockClock ? { LOCK_LOG } : {}),
    };
    const log = fs.openSync(path.join(OUT, 'logs', `${s.name}.log`), 'w');
    const child = spawn(process.execPath, ['index.js'], { cwd: path.join(ROOT, s.dir), env, stdio: ['ignore', log, log], windowsHide: true });
    children.push(child);
    process.stdout.write(`  Bật ${s.name} (cổng ${s.port}) ... `);
    if (!(await waitPort(s.port))) throw new Error(`${s.name} không lên được, xem ket-qua/logs/${s.name}.log`);
    console.log('xong');
  }
  await new Promise((r) => setTimeout(r, 3000)); // chờ booking tạo bảng / bật lịch chạy xong
};
const tatService = () => { for (const c of children.splice(0)) { try { c.kill(); } catch { /* đã tắt */ } } };

// Gọi API qua gateway test. Mỗi yêu cầu 1 kết nối mới (không dùng lại kết nối keep-alive đã bị server đóng).
const call = (method, p, token, body) => new Promise((resolve) => {
  const data = body ? JSON.stringify(body) : null;
  const t0 = performance.now();
  const req = http.request(GATEWAY + p, {
    method, agent: false,
    headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  }, (res) => {
    let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => (buf += c));
    res.on('end', () => { let d = null; try { d = JSON.parse(buf); } catch { /* không phải JSON */ } resolve({ status: res.statusCode, data: d, ms: performance.now() - t0 }); });
  });
  req.setTimeout(120000, () => req.destroy(new Error('quá 120 giây')));
  req.on('error', (e) => resolve({ status: 'ERR', data: { message: e.message }, ms: performance.now() - t0 }));
  if (data) req.write(data);
  req.end();
});

// n khách thật trong bản sao (có hồ sơ "Bản thân"), đặt mật khẩu test TRÊN BẢN SAO rồi đăng nhập
const chuanBiKhach = async (n) => {
  const bcrypt = require(path.join(ROOT, 'service-identity', 'node_modules', 'bcryptjs'));
  const hash = bcrypt.hashSync(PASS, 10);
  const rows = sql('identity', `SELECT u.id || '|' || u.email || '|' || p.id FROM "Users" u JOIN "PatientProfiles" p ON p.user_id = u.id AND p.relationship = 'Bản thân'
    WHERE u.role = 'CUSTOMER' AND u.status = 'ACTIVE' AND u.email NOT LIKE '%@walkin.glowskin.local' ORDER BY u.email LIMIT ${n}`).split('\n').filter(Boolean).map((l) => l.split('|'));
  if (rows.length < n) throw new Error(`Bản sao chỉ có ${rows.length} khách có hồ sơ "Bản thân", cần ${n}`);
  sql('identity', `UPDATE "Users" SET password_hash = '${hash}' WHERE id IN (${rows.map((r) => `'${r[0]}'`).join(',')})`);
  const khach = [];
  for (const [id, email, profileId] of rows) {
    const r = await call('POST', '/identity/auth/login', null, { email, password: PASS });
    if (!r.data?.token) throw new Error(`Không đăng nhập được ${email}: ${r.status} ${r.data?.message}`);
    khach.push({ id, email, profileId, token: r.data.token });
  }
  return khach;
};

const bacSi = () => sql('identity', `SELECT id FROM "Users" WHERE role = 'DOCTOR' AND status = 'ACTIVE' ORDER BY email LIMIT 1`);

// Ngày trống tiếp theo (từ 30 ngày tới trở đi) mà bác sĩ chưa có lịch; thêm ca sáng + chiều cho bác sĩ ngày đó
let nextOffset = 30;
const ngayTrong = (doctor) => {
  for (;;) {
    const date = sql('booking', `SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + ${nextOffset++}, 'YYYY-MM-DD')`);
    if (sql('booking', `SELECT count(*) FROM "Appointments" WHERE doctor_id = '${doctor}' AND appointment_date = '${date}'`) !== '0') continue;
    sql('booking', `INSERT INTO "WorkShifts"(id, employee_id, date, shift_type, status, "createdAt", "updatedAt")
      SELECT gen_random_uuid(), '${doctor}', '${date}', s::"enum_WorkShifts_shift_type", 'SCHEDULED', now(), now() FROM unnest(array['MORNING','AFTERNOON']) s
      WHERE NOT EXISTS (SELECT 1 FROM "WorkShifts" WHERE employee_id = '${doctor}' AND date = '${date}' AND shift_type::text = s)`);
    return date;
  }
};

// Khách đặt lịch khám tại phòng khám (không online => không cần ảnh)
const datLich = (k, doctor, date, time) => call('POST', '/booking/appointments', k.token, { patient_profile_id: k.profileId, doctor_id: doctor, appointment_date: date, appointment_time: time });

// Số lịch còn hiệu lực của bác sĩ tại 1 khung giờ (hoặc cả ngày nếu không truyền giờ), đếm thẳng trong CSDL bản sao
const demLich = (doctor, date, time) => Number(sql('booking', `SELECT count(*) FROM "Appointments" WHERE doctor_id = '${doctor}' AND appointment_date = '${date}'
  ${time ? `AND left(appointment_time::text, 5) = '${time}'` : ''} AND status NOT IN ('CANCELLED', 'NO_SHOW')`));

const docLockLog = () => fs.readFileSync(LOCK_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const xoaLockLog = () => fs.writeFileSync(LOCK_LOG, '');

let pass = 0; let fail = 0;
const ok = (ten, dat, chiTiet) => {
  if (dat) pass++; else fail++;
  console.log(`${dat ? 'ĐẠT ' : 'LỖI '} ${ten}${!dat && chiTiet !== undefined ? ` :: ${JSON.stringify(chiTiet).slice(0, 400)}` : ''}`);
};
const tongKet = () => ({ pass, fail });

const ghiKetQua = (ten, data) => {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${ten}.json`);
  fs.writeFileSync(file, JSON.stringify({ chay_luc: new Date().toISOString(), ...data }, null, 2));
  return file;
};

module.exports = {
  ROOT, OUT, DBS, sql, kiemTra, saoChepDb, xoaDb, apDungIndexLich, khoaTay, nhaKhoaTay, batService, tatService, call, chuanBiKhach, bacSi, ngayTrong, datLich, demLich,
  docLockLog, xoaLockLog, ok, tongKet, ghiKetQua,
};
