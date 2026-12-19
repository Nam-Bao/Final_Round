// TEST 1 - Đặt lịch đồng thời qua API thật.
//  A. 10 vòng: mỗi vòng 20 khách KHÁC NHAU gửi CÙNG LÚC yêu cầu đặt 1 bác sĩ - 1 ngày - 1 giờ.
//     Kỳ vọng: đúng 1 thành công (201), 19 bị 409 "Giờ này vừa có người đặt", CSDL chỉ có 1 lịch.
//  B. 20 khách cùng lúc, chia đôi 09:00 và 10:00 cùng bác sĩ cùng ngày.
//     Kỳ vọng: 2 thành công => khóa theo bác sĩ + ngày không chặn nhầm người đặt giờ khác.
const { chuanBiKhach, bacSi, ngayTrong, datLich, demLich, ok, ghiKetQua } = require('./lib/moi-truong');

const N = 20;
const GIO = ['08:00', '09:30', '10:30', '13:00', '14:00', '15:30', '16:30', '08:30', '11:00', '13:30'];

module.exports = async () => {
  console.log(`\n=== TEST 1: ${N} khách đặt cùng 1 giờ, lặp ${GIO.length} vòng`);
  const khach = await chuanBiKhach(N);
  const doctor = bacSi();
  const vong = [];
  for (const [i, gio] of GIO.entries()) {
    const ngay = ngayTrong(doctor);
    const t0 = performance.now();
    const rs = await Promise.all(khach.map((k) => datLich(k, doctor, ngay, gio))); // gửi cùng lúc, không chờ nhau
    const tong = performance.now() - t0;
    const thanhCong = rs.filter((r) => r.status === 201).length;
    const bi409 = rs.filter((r) => r.status === 409 && /vừa có người đặt/.test(r.data?.message || '')).length;
    const loiKhac = rs.filter((r) => r.status !== 201 && r.status !== 409);
    const trongDb = demLich(doctor, ngay, gio);
    vong.push({ vong: i + 1, ngay, gio, thanh_cong: thanhCong, bi_409: bi409, loi_khac: loiKhac.length, lich_trong_CSDL: trongDb, cham_nhat_ms: Math.round(Math.max(...rs.map((r) => r.ms))), tong_ms: Math.round(tong) });
    ok(`A${i + 1} ${ngay} ${gio}: ${thanhCong} thành công, ${bi409} bị 409, CSDL có ${trongDb} lịch`, thanhCong === 1 && bi409 === N - 1 && trongDb === 1, loiKhac.map((r) => `${r.status} ${r.data?.message}`));
  }
  console.table(vong);

  const ngayB = ngayTrong(doctor);
  const rsB = await Promise.all(khach.map((k, i) => datLich(k, doctor, ngayB, i % 2 ? '09:00' : '10:00')));
  const okB = rsB.filter((r) => r.status === 201).length;
  const dbB = demLich(doctor, ngayB);
  ok(`B ${ngayB}: 10 người đặt 09:00 + 10 người đặt 10:00 cùng lúc => ${okB} thành công, CSDL có ${dbB} lịch`, okB === 2 && dbB === 2, rsB.map((r) => r.status));

  const file = ghiKetQua('1-dong-thoi', { so_khach: N, vong, B: { ngay: ngayB, thanh_cong: okB, lich_trong_CSDL: dbB } });
  console.log(`Kết quả: ${file}`);
};
