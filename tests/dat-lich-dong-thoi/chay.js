// Chạy bộ test đặt lịch đồng thời trên CSDL BẢN SAO.
//   node tests/dat-lich-dong-thoi/chay.js [tat-ca|dong-thoi|doi-chung|tai|do-khoa|khoa-tay|kham-thay ...] [--giu]
//   --giu: không xóa CSDL bản sao *_e2e sau khi chạy (để mở pgAdmin xem lại dữ liệu test)
// Trình tự: kiểm tra -> sao chép CSDL thật sang *_e2e (chỉ ĐỌC CSDL thật) + áp unique index chống trùng giờ -> bật service ở cổng 500x -> chạy test -> tắt service, xóa *_e2e.
const path = require('path');
const { spawnSync } = require('child_process');
const m = require('./lib/moi-truong');

const TEST = {
  'dong-thoi': { ten: 'Đặt lịch đồng thời qua API', chay: () => require('./1-dong-thoi')() },
  'doi-chung': { ten: 'Đối chứng có khóa / không khóa', rieng: path.join(__dirname, '2-doi-chung-khong-khoa.js') },
  tai: { ten: 'Đo tải', chay: () => require('./3-tai')() },
  'do-khoa': { ten: 'Đo thời gian chờ / giữ khóa', chay: () => require('./4-do-thoi-gian-khoa')() },
  'khoa-tay': { ten: 'Khóa bị giữ bất thường (khóa tay)', chay: () => require('./5-khoa-tay')() },
  'kham-thay': { ten: 'Khám tại quầy thay cho lịch hẹn ngày sau', chay: () => require('./6-kham-thay-lich')() },
};

const args = process.argv.slice(2);
const giu = args.includes('--giu');
let chon = args.filter((a) => !a.startsWith('--'));
if (!chon.length || chon.includes('tat-ca')) chon = Object.keys(TEST);
const sai = chon.filter((c) => !TEST[c]);
if (sai.length) { console.error(`Không có test: ${sai.join(', ')}. Chọn trong: tat-ca, ${Object.keys(TEST).join(', ')}`); process.exit(2); }

let daDon = false;
const donDep = () => {
  if (daDon) return; daDon = true;
  console.log('\nDọn dẹp: tắt service test' + (giu ? ' (giữ CSDL *_e2e vì có --giu)' : ', xóa CSDL *_e2e'));
  m.tatService();
  if (!giu) m.xoaDb();
};
process.on('SIGINT', () => { donDep(); process.exit(130); });

(async () => {
  let loiTienTrinh = 0;
  try {
    console.log('1. Kiểm tra môi trường'); await m.kiemTra();
    console.log('2. Sao chép CSDL thật sang bản sao *_e2e'); m.saoChepDb();
    console.log('3. Bật service test (cổng 5000-5003, chặn mọi kết nối ra ngoài)'); await m.batService();
    console.log(`4. Chạy: ${chon.map((c) => TEST[c].ten).join(' | ')}`);
    for (const c of chon) {
      const t = TEST[c];
      if (t.rieng) {
        const r = spawnSync(process.execPath, [t.rieng], { stdio: 'inherit', cwd: m.ROOT });
        if (r.status !== 0) loiTienTrinh++;
      } else await t.chay();
    }
  } catch (e) {
    console.error(`\nDỪNG: ${e.message}`);
    loiTienTrinh++;
  } finally {
    donDep();
  }
  const { pass, fail } = m.tongKet();
  console.log(`\nTỔNG KẾT: ${pass} đạt, ${fail} lỗi${loiTienTrinh ? `, ${loiTienTrinh} phần chạy lỗi` : ''}. Chi tiết: ${m.OUT}`);
  process.exit(fail || loiTienTrinh ? 1 : 0);
})();
