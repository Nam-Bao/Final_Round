// TEST 5 - Khóa bị giữ bất thường (giống ai đó "khóa tay" trong pgAdmin bằng pg_advisory_lock và quên nhả).
// booking đặt lock_timeout 5 giây cho câu xin khóa bác sĩ + ngày (lockDoctor), nên kỳ vọng:
//  1. Đặt vào ngày bị khóa: khoảng 5 giây sau nhận 503 "đang được cập nhật, thử lại", không quay "đang tải" mãi.
//     Cùng lúc đó đặt ngày KHÁC của cùng bác sĩ vẫn thành công ngay.
//  2. 6 người cùng đặt vào ngày bị khóa (nhiều hơn 5 kết nối của pool) + 1 người đặt ngày khác:
//     cả 6 nhận 503, người đặt ngày khác vẫn thành công (chỉ chờ vài giây) => khóa kẹt không kéo cả booking treo theo.
//     (Trước khi có lock_timeout: 6 người chờ vô hạn, chiếm hết pool, mọi API booking lỗi sau 60 giây.)
//  3. Sau các lỗi 503 không còn kết nối booking nào nằm chờ khóa.
//  4. Nhả khóa tay => đặt vào ngày đó thành công ngay, CSDL đúng 1 lịch.
const { chuanBiKhach, bacSi, ngayTrong, datLich, demLich, sql, khoaTay, nhaKhoaTay, ok, ghiKetQua } = require('./lib/moi-truong');

const giay = (ms) => `${(ms / 1000).toFixed(1)} s`;
const choKhoa = () => Number(sql('booking', `SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`));

module.exports = async () => {
  console.log('\n=== TEST 5: khóa tay giữ khóa bác sĩ + ngày (giống pg_advisory_lock trong pgAdmin)');
  const khach = await chuanBiKhach(8);
  const doctor = bacSi();
  const ngayKhoa = ngayTrong(doctor);
  const ngayKhac = ngayTrong(doctor);
  const ketQua = {};
  await khoaTay(`${doctor}:${ngayKhoa}`);
  console.log(`Đã khóa tay ${doctor}:${ngayKhoa} (phiên psql "khoa-tay" trên booking_e2e)`);
  try {
    // 1
    const [r1, r1Khac] = await Promise.all([datLich(khach[0], doctor, ngayKhoa, '09:00'), datLich(khach[1], doctor, ngayKhac, '09:00')]);
    ketQua.buoc1 = { ngay_bi_khoa: { status: r1.status, code: r1.data?.code, message: r1.data?.message, thoi_gian: giay(r1.ms) }, ngay_khac: { status: r1Khac.status, thoi_gian: giay(r1Khac.ms) } };
    console.table(ketQua.buoc1);
    ok(`1. Ngày bị khóa: ${r1.status} ${r1.data?.code || ''} sau ${giay(r1.ms)} (kỳ vọng 503 SLOT_BUSY sau khoảng 5 giây)`, r1.status === 503 && r1.data?.code === 'SLOT_BUSY' && r1.ms >= 4500 && r1.ms < 9000, r1.data);
    ok(`1. Cùng lúc, ngày khác của bác sĩ: ${r1Khac.status} sau ${giay(r1Khac.ms)} (kỳ vọng 201 ngay)`, r1Khac.status === 201 && r1Khac.ms < 3000, r1Khac.data);

    // 2
    const gio = ['08:00', '08:30', '09:30', '10:00', '10:30', '11:00'];
    const p6 = gio.map((g, i) => datLich(khach[2 + i], doctor, ngayKhoa, g));
    await new Promise((r) => setTimeout(r, 300)); // 6 yêu cầu trên đã chiếm hết 5 kết nối của pool
    const pKhac = datLich(khach[0], doctor, ngayKhac, '10:00');
    const [r6, r2Khac] = await Promise.all([Promise.all(p6), pKhac]);
    ketQua.buoc2 = {
      ngay_bi_khoa: r6.map((r, i) => ({ gio: gio[i], status: r.status, code: r.data?.code, thoi_gian: giay(r.ms) })),
      ngay_khac: { status: r2Khac.status, thoi_gian: giay(r2Khac.ms) },
    };
    console.table(ketQua.buoc2.ngay_bi_khoa);
    console.log(`Ngày khác (gửi sau khi pool đã bị chiếm hết): ${r2Khac.status} sau ${giay(r2Khac.ms)}`);
    ok(`2. 6 người đặt ngày bị khóa: ${r6.filter((r) => r.status === 503).length}/6 nhận 503, chậm nhất ${giay(Math.max(...r6.map((r) => r.ms)))}`, r6.every((r) => r.status === 503 && r.data?.code === 'SLOT_BUSY'), r6.map((r) => r.status));
    ok(`2. Người đặt ngày khác vẫn được phục vụ: ${r2Khac.status} sau ${giay(r2Khac.ms)} (kỳ vọng 201, dưới 15 giây thay vì treo 60 giây)`, r2Khac.status === 201 && r2Khac.ms < 15000, r2Khac.data);

    // 3
    const conCho = choKhoa();
    ketQua.buoc3 = { ket_noi_booking_con_cho_khoa: conCho };
    ok(`3. Sau khi trả 503, không còn kết nối nào nằm chờ khóa: ${conCho}`, conCho === 0);
  } finally {
    nhaKhoaTay();
  }
  // 4
  await new Promise((r) => setTimeout(r, 300));
  const r4 = await datLich(khach[1], doctor, ngayKhoa, '09:00');
  const lich = demLich(doctor, ngayKhoa);
  ketQua.buoc4 = { status: r4.status, thoi_gian: giay(r4.ms), lich_ngay_bi_khoa_trong_CSDL: lich };
  ok(`4. Nhả khóa tay rồi đặt lại: ${r4.status} sau ${giay(r4.ms)}, CSDL ngày đó có ${lich} lịch`, r4.status === 201 && r4.ms < 3000 && lich === 1, r4.data);
  console.log(`Kết quả: ${ghiKetQua('5-khoa-tay', { ngay_bi_khoa: ngayKhoa, ngay_khac: ngayKhac, ...ketQua })}`);
};
