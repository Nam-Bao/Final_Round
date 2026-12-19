// TEST 3 - Đo tải: hệ thống chịu bao nhiêu yêu cầu đặt lịch cùng lúc mà không treo, không lỗi, không trùng.
//  Tệ nhất: N yêu cầu cùng 1 bác sĩ - 1 ngày - 1 giờ (tất cả xếp hàng chờ 1 khóa).
//  Thực tế hơn: N yêu cầu rải trên nhiều ngày / giờ của 1 bác sĩ.
// Dùng lại 20 khách, mỗi khách gửi nhiều yêu cầu.
const { chuanBiKhach, bacSi, ngayTrong, datLich, sql, ok, ghiKetQua } = require('./lib/moi-truong');

const GIO = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30'];
const MUC = (process.env.TAI_MUC || '20,50,100,200').split(',').map(Number);

module.exports = async () => {
  console.log(`\n=== TEST 3: đo tải ${MUC.join(' / ')} yêu cầu cùng lúc`);
  const khach = await chuanBiKhach(20);
  const doctor = bacSi();
  const bang = [];
  const chay = async (kichBan, N, chon) => {
    const ds = Array.from({ length: N }, (_, i) => ({ k: khach[i % khach.length], ...chon(i) }));
    const t0 = performance.now();
    const rs = await Promise.all(ds.map((r) => datLich(r.k, doctor, r.ngay, r.gio)));
    const tong = performance.now() - t0;
    const ngays = [...new Set(ds.map((r) => r.ngay))].map((d) => `'${d}'`).join(',');
    const trong = `doctor_id = '${doctor}' AND appointment_date IN (${ngays}) AND status NOT IN ('CANCELLED', 'NO_SHOW')`;
    const lich = Number(sql('booking', `SELECT count(*) FROM "Appointments" WHERE ${trong}`));
    const trung = Number(sql('booking', `SELECT count(*) FROM (SELECT appointment_date, left(appointment_time::text, 5) FROM "Appointments" WHERE ${trong} GROUP BY 1, 2 HAVING count(*) > 1) x`));
    const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
    const khung = new Set(ds.map((r) => `${r.ngay} ${r.gio}`)).size;
    const row = {
      kich_ban: kichBan, so_yeu_cau: N, so_khung_gio: khung, thanh_cong: rs.filter((r) => r.status === 201).length, bi_409: rs.filter((r) => r.status === 409).length,
      loi_khac: rs.filter((r) => r.status !== 201 && r.status !== 409).length, lich_trong_CSDL: lich, khung_bi_trung: trung,
      trung_vi_ms: Math.round(ms[Math.floor(N / 2)]), cham_nhat_ms: Math.round(ms[N - 1]), tong_ms: Math.round(tong),
    };
    bang.push(row);
    ok(`${kichBan}, ${N} yêu cầu: ${row.thanh_cong} thành công, ${row.loi_khac} lỗi khác, ${trung} khung trùng, chậm nhất ${row.cham_nhat_ms} ms`,
      row.loi_khac === 0 && trung === 0 && row.thanh_cong === khung && lich === khung,
      rs.filter((r) => r.status !== 201 && r.status !== 409).map((r) => `${r.status} ${r.data?.message || ''}`));
  };
  for (const N of MUC) { const ngay = ngayTrong(doctor); await chay('Tệ nhất: cùng 1 giờ', N, () => ({ ngay, gio: '09:00' })); }
  for (const N of MUC.filter((n) => n > 20)) {
    const ngays = Array.from({ length: Math.ceil(N / GIO.length) }, () => ngayTrong(doctor));
    await chay('Rải nhiều ngày / giờ', N, (i) => ({ ngay: ngays[Math.floor(i / GIO.length)], gio: GIO[i % GIO.length] }));
  }
  console.table(bang);
  console.log(`Kết quả: ${ghiKetQua('3-tai', { bang })}`);
};
