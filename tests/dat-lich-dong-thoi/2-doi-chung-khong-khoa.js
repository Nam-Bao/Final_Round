// TEST 2 - Đối chứng: vì sao phải có khóa VÀ unique index.
// Chạy CÙNG logic "kiểm tra giờ trống rồi tạo lịch" trong transaction (giống createAppointment) cho 20 yêu cầu cùng lúc, 3 cách:
//   1. KHÔNG khóa, KHÔNG index: các transaction cùng thấy giờ còn trống => tạo nhiều lịch trùng giờ (lỗi gốc cần chống).
//   2. KHÔNG khóa, CÓ index appointments_slot_uq: CSDL tự từ chối dòng trùng => vẫn 1 lịch (lớp chặn cuối khi code quên khóa).
//   3. CÓ khóa pg_advisory_xact_lock(bác sĩ:ngày) + index, như code thật => 1 lịch, người sau bị code từ chối êm (409) trước khi chạm index.
// Dùng model Appointment của service-booking, ghi thẳng vào CSDL bản sao booking_e2e (không qua API).
// Chạy riêng 1 tiến trình (chay.js gọi), để .env của service-booking không lẫn sang các service khác.
const path = require('path');
const { ROOT, sql, ghiKetQua, apDungIndexLich } = require('./lib/moi-truong');

const N = 20; const VONG = 5;

const main = async () => {
  require(path.join(ROOT, 'service-booking', 'node_modules', 'dotenv')).config({ path: path.join(ROOT, 'service-booking', '.env'), quiet: true });
  process.env.DB_NAME = 'booking_e2e'; // CHỈ bản sao
  const { sequelize, Appointment } = require(path.join(ROOT, 'service-booking', 'models'));
  const { Op } = require(path.join(ROOT, 'service-booking', 'node_modules', 'sequelize'));
  sequelize.options.logging = false;

  const doctor = sql('identity', `SELECT id FROM "Users" WHERE role = 'DOCTOR' AND status = 'ACTIVE' ORDER BY email LIMIT 1`);
  const khach = sql('identity', `SELECT u.id || '|' || p.id FROM "Users" u JOIN "PatientProfiles" p ON p.user_id = u.id AND p.relationship = 'Bản thân'
    WHERE u.role = 'CUSTOMER' AND u.status = 'ACTIVE' ORDER BY u.email LIMIT ${N}`).split('\n').map((l) => { const [id, profileId] = l.split('|'); return { id, profileId }; });

  const thuDat = (coKhoa, slot, k) => sequelize.transaction(async (t) => {
    if (coKhoa) await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', { replacements: { key: `${slot.doctor}:${slot.date}` }, transaction: t });
    const daCo = await Appointment.count({ where: { doctor_id: slot.doctor, appointment_date: slot.date, appointment_time: { [Op.in]: [slot.time, `${slot.time}:00`] }, status: { [Op.notIn]: ['CANCELLED', 'NO_SHOW'] } }, transaction: t });
    if (daCo > 0) return 'TU_CHOI';
    await Appointment.create({ customer_id: k.id, patient_profile_id: k.profileId, doctor_id: slot.doctor, type: 'NEW_EXAM', appointment_date: slot.date, appointment_time: slot.time, symptoms: '', status: 'PENDING_PAYMENT' }, { transaction: t });
    return 'TAO';
  });

  const biIndexChan = (e) => e?.name === 'SequelizeUniqueConstraintError' && (e.original || e.parent)?.constraint === 'appointments_slot_uq';
  const CACH = [
    { ten: 'KHÔNG khóa, KHÔNG index', coKhoa: false, coIndex: false },
    { ten: 'KHÔNG khóa, CÓ index', coKhoa: false, coIndex: true },
    { ten: 'CÓ khóa, CÓ index (code thật)', coKhoa: true, coIndex: true },
  ];
  console.log(`\n=== TEST 2: đối chứng ${N} yêu cầu cùng lúc, ${CACH.length} cách x ${VONG} vòng`);
  const bang = [];
  let offset = 2000; // ngày rất xa, không trùng các test khác
  for (const cach of CACH) {
    const ngays = [];
    if (!cach.coIndex) sql('booking', 'DROP INDEX IF EXISTS appointments_slot_uq'); // CHỈ trên bản sao, tạo lại ngay sau cách này
    try {
      for (let v = 1; v <= VONG; v++) {
        const date = sql('booking', `SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + ${offset++}, 'YYYY-MM-DD')`);
        ngays.push(date);
        const slot = { doctor, date, time: '09:00' };
        const rs = await Promise.allSettled(khach.map((k) => thuDat(cach.coKhoa, slot, k)));
        const trongDb = Number(sql('booking', `SELECT count(*) FROM "Appointments" WHERE doctor_id = '${doctor}' AND appointment_date = '${date}' AND status NOT IN ('CANCELLED', 'NO_SHOW')`));
        const loiLa = rs.filter((x) => x.status === 'rejected' && !biIndexChan(x.reason));
        bang.push({
          cach: cach.ten, vong: v, ngay: date,
          tao_duoc: rs.filter((x) => x.value === 'TAO').length,
          code_tu_choi: rs.filter((x) => x.value === 'TU_CHOI').length,
          CSDL_chan: rs.filter((x) => x.status === 'rejected' && biIndexChan(x.reason)).length,
          loi_khac: loiLa.length,
          lich_trong_CSDL: trongDb,
          ket_qua: trongDb === 1 ? 'đúng (1 lịch)' : `TRÙNG ${trongDb} lịch`,
          ...(loiLa.length ? { chi_tiet_loi: loiLa[0].reason?.message } : {}),
        });
      }
    } finally {
      if (!cach.coIndex) {
        // xóa lịch trùng vừa tạo (chỉ ngày test, chỉ trên bản sao) rồi tạo lại index đúng như script devops
        sql('booking', `DELETE FROM "Appointments" WHERE doctor_id = '${doctor}' AND appointment_date IN (${ngays.map((d) => `'${d}'`).join(',')})`);
        apDungIndexLich();
      }
    }
  }
  console.table(bang);
  console.log(`(Không khóa thì số lịch trùng tối đa = số kết nối CSDL chạy song song = pool của Sequelize: ${sequelize.connectionManager.pool?.maxSize ?? 5})`);
  console.log(`Kết quả: ${ghiKetQua('2-doi-chung-khong-khoa', { so_yeu_cau: N, bang })}`);
  await sequelize.close();
  const cua = (ten) => bang.filter((r) => r.cach === ten);
  const trung = cua(CACH[0].ten).filter((r) => r.lich_trong_CSDL > 1).length;
  const indexDung = cua(CACH[1].ten).filter((r) => r.lich_trong_CSDL === 1 && r.loi_khac === 0 && r.CSDL_chan > 0).length;
  const khoaDung = cua(CACH[2].ten).filter((r) => r.lich_trong_CSDL === 1 && r.loi_khac === 0 && r.code_tu_choi === N - 1).length;
  console.log(`${trung ? 'ĐẠT ' : 'LƯU Ý'} Không khóa, không index: ${trung}/${VONG} vòng bị trùng (tái hiện lỗi gốc).`);
  console.log(`${indexDung === VONG ? 'ĐẠT ' : 'LỖI '} Không khóa, có index: ${indexDung}/${VONG} vòng đúng 1 lịch, các yêu cầu chạy song song với người đầu bị CSDL chặn bằng lỗi trùng index.`);
  console.log(`${khoaDung === VONG ? 'ĐẠT ' : 'LỖI '} Có khóa + index: ${khoaDung}/${VONG} vòng đúng 1 lịch, code từ chối ${N - 1} yêu cầu còn lại (409).`);
  process.exit(indexDung === VONG && khoaDung === VONG ? 0 : 1);
};

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
