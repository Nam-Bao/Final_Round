// TEST 4 - Đo thời gian CHỜ khóa và GIỮ khóa của từng yêu cầu (đồng hồ: lib/preload-dong-ho-khoa.js gắn vào service-booking).
//  Kịch bản 1 (3 lần): X đặt 09:00, Y đặt 10:00 cùng lúc, cùng bác sĩ cùng ngày => 1 khóa chung, Y chờ X nhả rồi mới vào, cả 2 thành công.
//  Kịch bản 2: 20 khách cùng đặt 09:00 => xếp hàng lần lượt qua 1 khóa, 1 người tạo lịch, 19 người rollback (409).
const { chuanBiKhach, bacSi, ngayTrong, datLich, docLockLog, xoaLockLog, ok, ghiKetQua } = require('./lib/moi-truong');

const f = (x) => `${x.toFixed(1)} ms`;

module.exports = async () => {
  console.log('\n=== TEST 4: đo thời gian chờ / giữ khóa');
  const khach = await chuanBiKhach(20);
  const doctor = bacSi();
  // làm nóng 1 lượt (kết nối CSDL, nạp code) để số đo không tính thời gian khởi động
  await datLich(khach[0], doctor, ngayTrong(doctor), '08:00');

  const ketQua = [];
  const kichBan = async (tieuDe, ds) => {
    xoaLockLog();
    const batDau = performance.timeOrigin + performance.now();
    const rs = await Promise.all(ds.map((r) => datLich(r.k, doctor, r.ngay, r.gio)));
    await new Promise((r) => setTimeout(r, 300)); // chờ dòng log cuối được ghi
    const ev = docLockLog().sort((a, b) => a.duoc - b.duoc);
    const bang = ev.map((e, i) => ({
      thu_tu_duoc_khoa: i + 1, xin_khoa_luc: f(e.xin - batDau), duoc_khoa_luc: f(e.duoc - batDau), nha_khoa_luc: f(e.nha - batDau),
      CHO_khoa: f(e.duoc - e.xin), GIU_khoa: f(e.nha - e.duoc), ket_thuc: e.ket_thuc === 'commit' ? 'tạo lịch' : 'rollback (409)',
      sau_khi_truoc_gui_nha: i ? f(e.duoc - ev[i - 1].gui_nha) : '-',
    }));
    console.log(`\n--- ${tieuDe}`);
    console.table(bang);
    const khoa = [...new Set(ev.map((e) => e.khoa))];
    const giu = ev.map((e) => e.nha - e.duoc); const cho = ev.map((e) => e.duoc - e.xin);
    console.log(`Số khóa khác nhau: ${khoa.length} (${khoa[0]}). Giữ khóa trung bình ${f(giu.reduce((a, b) => a + b, 0) / giu.length)}, chờ lâu nhất ${f(Math.max(...cho))}.`);
    console.log(`Kết quả API: ${rs.map((r, i) => `${ds[i].ten || `khách ${i + 1}`} ${ds[i].gio} -> ${r.status}`).join(', ')}`);
    // Không ai được khóa khi người khác còn đang giữ: mỗi người chỉ được khóa SAU khi người trước đã gửi COMMIT/ROLLBACK
    const khongChongLan = ev.every((e, i) => i === 0 || e.duoc >= ev[i - 1].gui_nha);
    ketQua.push({ kich_ban: tieuDe, so_khoa: khoa.length, khong_chong_lan: khongChongLan, bang });
    return { rs, ev, khoa, khongChongLan };
  };

  for (let lan = 1; lan <= 3; lan++) {
    const ngay = ngayTrong(doctor);
    const { rs, khoa, khongChongLan } = await kichBan(`Kịch bản 1 (lần ${lan}): X đặt 09:00, Y đặt 10:00 cùng lúc, ngày ${ngay}`,
      [{ k: khach[1], ten: 'X', ngay, gio: '09:00' }, { k: khach[2], ten: 'Y', ngay, gio: '10:00' }]);
    ok(`Kịch bản 1 lần ${lan}: 1 khóa chung, không chồng lấn, cả X và Y đều đặt được`, khoa.length === 1 && khongChongLan && rs.every((r) => r.status === 201));
  }
  const ngay2 = ngayTrong(doctor);
  const { rs, khoa, khongChongLan } = await kichBan(`Kịch bản 2: 20 khách cùng đặt 09:00 ngày ${ngay2}`, khach.map((k) => ({ k, ngay: ngay2, gio: '09:00' })));
  ok('Kịch bản 2: 1 khóa, lần lượt từng người, 1 thành công + 19 bị 409', khoa.length === 1 && khongChongLan && rs.filter((r) => r.status === 201).length === 1 && rs.filter((r) => r.status === 409).length === 19);
  console.log(`\nGhi chú: "xin khóa lúc" của người sau có thể trễ vì service chỉ có 5 kết nối CSDL (pool mặc định), phải chờ có kết nối mới gửi được câu xin khóa.`);
  console.log(`Kết quả: ${ghiKetQua('4-do-thoi-gian-khoa', { ketQua })}`);
};
