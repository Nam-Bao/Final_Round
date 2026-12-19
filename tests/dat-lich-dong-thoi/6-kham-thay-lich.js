// TEST 6 - Khám hôm nay tại quầy thay cho lịch đã hẹn ngày sau (chuyển cọc ở mốc bác sĩ Hoàn tất khám).
// Chạy trên CSDL bản sao; khách là khách MỚI (chưa từng khám) để phí khám = 100.000đ. Cọc đặt lịch được giả lập bằng SQL
// (đánh dấu hóa đơn đã trả như khi SePay báo tiền về) để không phụ thuộc cổng thanh toán.
//  A. Cọc 50k: lịch cũ bị GIỮ trong lúc lượt tại quầy còn mở (khách / CSKH hủy, đổi đều 409), trả về hàng chờ không chuyển cọc,
//     Hoàn tất khám => lịch cũ hủy (TRANSFERRED), giờ cũ trống lại, bấm Hoàn tất lần 2 không chuyển thêm, chốt bill thu 50k, có email.
//  B. Lịch online đã trả 100k => chốt bill thu 0đ.
//  C. Khách bỏ về (CSKH ghi rời đi) => lịch cũ còn nguyên, khách tự hủy được bình thường.
//  D. Khách hủy lịch cũ TRƯỚC khi tạo lượt tại quầy => không tạo được lượt chuyển cọc (400); lịch của hồ sơ khác cũng 400.
//  E. Khách bấm hủy lịch cũ đúng lúc CSKH tạo lượt tại quầy (5 vòng): không bao giờ cả 2 cùng thành công.
//  F. Báo cáo doanh thu hôm nay: phí khám tính đúng 1 lần mỗi lượt (100k), cọc chuyển không tính thêm, không tính "mất cọc".
const path = require('path');
const { ROOT, sql, call, bacSi, ngayTrong, datLich, ok, ghiKetQua } = require('./lib/moi-truong');

const PASS = 'E2eTest123!'; // chỉ đặt trên CSDL bản sao
const bcrypt = require(path.join(ROOT, 'service-identity', 'node_modules', 'bcryptjs'));
const HASH = bcrypt.hashSync(PASS, 10);
const A = '/booking/appointments';

const login = async (id, email) => {
  sql('identity', `UPDATE "Users" SET password_hash = '${HASH}' WHERE id = '${id}'`);
  const r = await call('POST', '/identity/auth/login', null, { email, password: PASS });
  if (!r.data?.token) throw new Error(`Không đăng nhập được ${email}: ${r.status} ${r.data?.message}`);
  return r.data.token;
};
const nhanVien = async (dieuKien) => {
  const row = sql('identity', `SELECT id || '|' || email FROM "Users" WHERE ${dieuKien} AND status = 'ACTIVE' ORDER BY email LIMIT 1`);
  if (!row) throw new Error(`Bản sao không có nhân viên: ${dieuKien}`);
  const [id, email] = row.split('|');
  return { id, token: await login(id, email) };
};

// Khách chưa từng khám (phí khám 100k), hôm nay chưa có lịch
const khachMoi = async (n, today) => {
  const daKham = new Set(sql('booking', `SELECT DISTINCT customer_id FROM "Appointments" WHERE status IN ('WAITING_FOR_SALE', 'COMPLETED')
    OR (appointment_date = '${today}' AND status NOT IN ('CANCELLED', 'NO_SHOW'))`).split('\n').filter(Boolean));
  const rows = sql('identity', `SELECT u.id || '|' || u.email || '|' || p.id FROM "Users" u JOIN "PatientProfiles" p ON p.user_id = u.id AND p.relationship = 'Bản thân'
    WHERE u.role = 'CUSTOMER' AND u.status = 'ACTIVE' AND u.email NOT LIKE '%@walkin.glowskin.local' ORDER BY u.email DESC LIMIT 400`)
    .split('\n').filter(Boolean).map((l) => l.split('|')).filter(([id]) => !daKham.has(id)).slice(0, n);
  if (rows.length < n) throw new Error(`Bản sao chỉ có ${rows.length} khách chưa từng khám, cần ${n}`);
  const out = [];
  for (const [id, email, profileId] of rows) out.push({ id, email, profileId, token: await login(id, email) });
  return out;
};

const docLich = (id) => {
  const [status, transferred, fromId] = sql('booking', `SELECT status || '|' || coalesce(transferred_deposit, 0) || '|' || coalesce(transfer_from_id::text, '') FROM "Appointments" WHERE id = '${id}'`).split('|');
  return { status, transferred: Number(transferred), fromId };
};
const soLanChuyen = (id) => Number(sql('booking', `SELECT count(*) FROM "AppointmentCancellations" WHERE appointment_id = '${id}' AND deposit_outcome = 'TRANSFERRED'`));
const canPhaiThu = (id) => Number(sql('booking', `SELECT coalesce(breakdown->>'amount_due_now', '-1') FROM "Invoices" WHERE appointment_id = '${id}'`));

module.exports = async () => {
  console.log('\n=== TEST 6: khám tại quầy thay cho lịch hẹn ngày sau (chuyển cọc khi Hoàn tất khám)');
  const today = sql('booking', `SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')`);
  const doctor = bacSi();
  // Ca hôm nay cho bác sĩ test (bản sao), để có bác sĩ nhận khách tại quầy
  sql('booking', `INSERT INTO "WorkShifts"(id, employee_id, date, shift_type, status, "createdAt", "updatedAt")
    SELECT gen_random_uuid(), '${doctor}', '${today}', s::"enum_WorkShifts_shift_type", 'SCHEDULED', now(), now() FROM unnest(array['MORNING','AFTERNOON']) s
    WHERE NOT EXISTS (SELECT 1 FROM "WorkShifts" WHERE employee_id = '${doctor}' AND date = '${today}' AND shift_type::text = s)`);
  sql('booking', `UPDATE "WorkShifts" SET status = 'SCHEDULED' WHERE employee_id = '${doctor}' AND date = '${today}'`);
  // Bác sĩ test không đang khám dở ai hôm nay
  sql('booking', `UPDATE "Appointments" SET status = 'WAITING' WHERE doctor_id = '${doctor}' AND appointment_date = '${today}' AND status = 'IN_PROGRESS'`);
  const docRow = sql('identity', `SELECT email FROM "Users" WHERE id = '${doctor}'`);
  const bs = { id: doctor, token: await login(doctor, docRow) };
  const cskh = await nhanVien(`role = 'CONSULTANT'`);
  const ql = await nhanVien(`role = 'GEN_MANAGER'`);
  const khach = await khachMoi(8, today);
  const ngay = ngayTrong(doctor); // ngày hẹn (trong tương lai)
  const ketQua = { ngay_hen: ngay, hom_nay: today };

  const revenue = async () => (await call('GET', `/booking/reports/revenue?from=${today}&to=${today}`, ql.token)).data?.totals || {};
  const dt0 = await revenue();

  // Khách đặt lịch + giả lập đã trả cọc (như khi tiền về)
  const datCoc = async (k, gio, { online = false, coc = 50000, ngayHen = ngay } = {}) => {
    const r = await datLich(k, doctor, ngayHen, gio);
    if (r.status !== 201) throw new Error(`Đặt lịch ${gio} lỗi: ${r.status} ${r.data?.message}`);
    const id = r.data.data.id;
    sql('booking', `UPDATE "Appointments" SET status = '${online ? 'WAITING' : 'CONFIRMED'}'${online ? `, pre_notes = '[ONLINE] Khám online test'` : ''} WHERE id = '${id}'`);
    sql('booking', `UPDATE "Invoices" SET payment_status = 'PAID', total_amount = ${coc} WHERE appointment_id = '${id}'`);
    return id;
  };
  const sangLoc = (profileId) => sql('booking', `INSERT INTO "PatientSafeties"(patient_profile_id, flags, screened_at, "createdAt", "updatedAt")
    VALUES ('${profileId}', '[]', now(), now(), now()) ON CONFLICT (patient_profile_id) DO UPDATE SET screened_at = now()`);
  const taoLuot = (k, transfer_from_id) => call('POST', `${A}/walk-in`, cskh.token, { customer_id: k.id, patient_profile_id: k.profileId, reason: 'Nổi mụn vùng trán', transfer_from_id });
  const dsChuyen = async (k) => (await call('GET', `${A}/walk-in/transferable?customer_id=${k.id}&patient_profile_id=${k.profileId}`, cskh.token)).data?.data || [];
  const moiVao = async (k, id) => { sangLoc(k.profileId); return call('PUT', `${A}/${id}/invite`, cskh.token, { doctor_id: doctor, confirm_warnings: true, reason: 'Nổi mụn vùng trán' }); };
  const batDau = (id) => call('PUT', `${A}/${id}/start-exam`, bs.token);
  const hoanTat = (id) => call('PUT', `${A}/${id}/finish-exam`, bs.token, { diagnosis: 'Mụn viêm nhẹ (test)', doctor_notes: 'test', prescriptions: [] });
  const chotBill = (id) => call('PUT', `${A}/${id}/checkout`, cskh.token, { payment_method: 'CASH', selected_services: [], selected_packages: [], selected_medicines: [] });
  const khachHuy = (k, id) => call('PUT', `${A}/${id}/cancel`, k.token, { reason: 'Khách bận việc đột xuất', accept_forfeit: true });

  // ---------- A. Cọc 50k ----------
  const kA = khach[0];
  const oldA = await datCoc(kA, '09:00');
  const ds1 = await dsChuyen(kA);
  const itemA = ds1.find((x) => x.id === oldA);
  ok(`A1. CSKH thấy lịch ${ngay} 09:00 trong danh sách khám thay được, cọc ${itemA?.deposit_paid}`, itemA && itemA.deposit_paid === 50000, ds1);
  const wA = await taoLuot(kA, oldA);
  const walkA = wA.data?.data?.id;
  ok(`A2. Tạo lượt tại quầy thay lịch: ${wA.status}, phí khám ${wA.data?.exam_fee}, cọc dự kiến ${wA.data?.transfer?.deposit_paid}`, wA.status === 201 && wA.data.exam_fee === 100000 && wA.data.transfer?.deposit_paid === 50000, wA.data);
  ok('A3. Lịch đang được giữ không còn trong danh sách khám thay được', !(await dsChuyen(kA)).some((x) => x.id === oldA));
  const giu = [
    ['khách tự hủy', await khachHuy(kA, oldA)],
    ['khách tự đổi giờ', await call('PUT', `${A}/${oldA}/customer-reschedule`, kA.token, { appointment_date: ngay, appointment_time: '14:00' })],
    ['CSKH dời lịch', await call('PUT', `${A}/${oldA}/reschedule`, cskh.token, { appointment_date: ngay, appointment_time: '14:30', note: 'test' })],
    ['CSKH sửa lịch', await call('PUT', `${A}/${oldA}`, cskh.token, { appointment_time: '15:00' })],
    ['CSKH hủy (phòng khám)', await call('PUT', `${A}/${oldA}/cancel`, cskh.token, { initiator: 'CLINIC', reason: 'Phòng khám hủy để test' })],
  ];
  for (const [ten, r] of giu) ok(`A4. Trong lúc lượt tại quầy còn mở, ${ten}: ${r.status} ${r.data?.code || ''} (kỳ vọng 409 RESERVED_FOR_WALK_IN)`, r.status === 409 && r.data?.code === 'RESERVED_FOR_WALK_IN', r.data);
  ok(`A4. Lịch cũ vẫn nguyên: ${docLich(oldA).status}`, docLich(oldA).status === 'CONFIRMED');
  const cauKhach = [giu[0][1].data?.message, giu[1][1].data?.message];
  ok(`A4. Câu báo cho khách viết cho khách đọc, có số cọc: "${cauKhach[0]}"`, cauKhach.every((c) => /^Bạn đang khám/.test(c) && c.includes('50.000đ') && !/CSKH|walk-in/i.test(c)), cauKhach);
  const lichSu = (await call('GET', `${A}/my-history`, kA.token)).data?.data || [];
  ok('A4. Sổ lịch khám của khách: lịch cũ có lý do đang giữ (ẩn nút Hủy / Đổi), các lịch khác không có', !!lichSu.find((x) => x.id === oldA)?.held_message && lichSu.filter((x) => x.held_message).length === 1);

  const inv = await moiVao(kA, walkA);
  ok(`A5. Mời vào phòng: ${inv.status}`, inv.status === 200, inv.data);
  const st1 = await batDau(walkA);
  const back = await call('PUT', `${A}/${walkA}/return-to-queue`, bs.token);
  ok(`A6. Bắt đầu khám rồi trả về hàng chờ (${st1.status}, ${back.status}): lịch cũ vẫn ${docLich(oldA).status}, chưa chuyển cọc`, st1.status === 200 && back.status === 200 && docLich(oldA).status === 'CONFIRMED' && soLanChuyen(oldA) === 0);
  // Lượt tại quầy đang ở hàng chờ bác sĩ: CSKH không dời được sang ngày khác (dời được thì lịch cũ hết bị giữ)
  const gioA = sql('booking', `SELECT left(appointment_time::text, 5) FROM "Appointments" WHERE id = '${walkA}'`);
  const doi = [
    ['sửa ngày', await call('PUT', `${A}/${walkA}`, cskh.token, { appointment_date: ngay, appointment_time: '14:00' })],
    ['sửa giờ', await call('PUT', `${A}/${walkA}`, cskh.token, { appointment_date: today, appointment_time: gioA === '16:30' ? '16:00' : '16:30' })],
    ['dời lịch', await call('PUT', `${A}/${walkA}/reschedule`, cskh.token, { appointment_date: ngay, appointment_time: '14:00', note: 'test' })],
    ['ghi không đến', await call('PUT', `${A}/${walkA}/no-show`, cskh.token, {})],
  ];
  for (const [ten, r] of doi) ok(`A6. CSKH ${ten} lượt tại quầy: ${r.status} (kỳ vọng bị từ chối)`, r.status === 409 || r.status === 400, r.data);
  const bacSi2 = sql('identity', `SELECT id FROM "Users" WHERE role = 'DOCTOR' AND status = 'ACTIVE' AND id <> '${doctor}' ORDER BY email LIMIT 1`);
  sql('booking', `DELETE FROM "WorkShifts" WHERE employee_id = '${bacSi2}' AND date = '${today}'`);
  const doiBs0 = await call('PUT', `${A}/${walkA}`, cskh.token, { doctor_id: bacSi2, appointment_date: today, appointment_time: gioA });
  sql('booking', `INSERT INTO "WorkShifts"(id, employee_id, date, shift_type, status, "createdAt", "updatedAt") VALUES (gen_random_uuid(), '${bacSi2}', '${today}', 'AFTERNOON', 'SCHEDULED', now(), now())`);
  const doiBs1 = await call('PUT', `${A}/${walkA}`, cskh.token, { doctor_id: bacSi2, appointment_date: today, appointment_time: gioA });
  const doiBs2 = await call('PUT', `${A}/${walkA}`, cskh.token, { doctor_id: doctor, appointment_date: today, appointment_time: gioA });
  ok(`A6. Đổi bác sĩ cho lượt tại quầy: không có ca ${doiBs0.status}, có ca ${doiBs1.status}, đổi về ${doiBs2.status}; lịch cũ vẫn bị giữ`,
    doiBs0.status === 400 && doiBs1.status === 200 && doiBs2.status === 200 && (await khachHuy(kA, oldA)).status === 409, [doiBs0.data, doiBs1.data, doiBs2.data]);
  const st2 = await batDau(walkA);
  const [f1, f2] = await Promise.all([hoanTat(walkA), hoanTat(walkA)]); // bấm đúp
  const fOk = [f1, f2].filter((r) => r.status === 200);
  ok(`A7. Bấm Hoàn tất 2 lần cùng lúc: ${f1.status}/${f2.status} (kỳ vọng đúng 1 lần 200)`, st2.status === 200 && fOk.length === 1, [f1.data, f2.data]);
  const tr = fOk[0]?.data?.transfer;
  ok(`A8. Phản hồi Hoàn tất có chuyển cọc ${tr?.deposit}`, tr?.done === true && tr.deposit === 50000, fOk[0]?.data?.transfer);
  const f3 = await hoanTat(walkA);
  ok(`A9. Bấm Hoàn tất lần nữa sau đó: ${f3.status} (kỳ vọng bị từ chối)`, f3.status === 400 || f3.status === 409, f3.data);
  ok(`A10. Lịch cũ ${docLich(oldA).status}, đúng ${soLanChuyen(oldA)} bản ghi TRANSFERRED; lượt tại quầy nhận ${docLich(walkA).transferred}`,
    docLich(oldA).status === 'CANCELLED' && soLanChuyen(oldA) === 1 && docLich(walkA).transferred === 50000);
  const datLai = await datLich(khach[1], doctor, ngay, '09:00');
  ok(`A11. Giờ cũ ${ngay} 09:00 trống lại, khách khác đặt được: ${datLai.status}`, datLai.status === 201, datLai.data);
  const q = await call('GET', '/booking/appointments/consultant-queues', cskh.token);
  const hot = (q.data?.data?.hotLeads || []).find((x) => x.id === walkA);
  ok(`A12. Hàng chờ thu ngân: đã cọc ${hot?.deposit_paid}, transfer_from.done=${hot?.transfer_from?.done}`, hot && hot.deposit_paid === 50000 && hot.transfer_from?.done === true, hot || q.status);
  const bA = await chotBill(walkA);
  ok(`A13. Chốt bill tiền mặt: ${bA.status}, còn phải thu ${canPhaiThu(walkA)} (kỳ vọng 50.000)`, bA.status === 200 && canPhaiThu(walkA) === 50000, bA.data);
  const mail = sql('identity', `SELECT count(*) FROM "EmailLogs" WHERE template = 'APPOINTMENT_TRANSFERRED' AND key LIKE '%APT_TRANSFERRED:${oldA}%'`);
  ok(`A14. Có email "khám tại quầy thay lịch hẹn" cho khách (${mail} bản ghi)`, mail === '1');

  // ---------- B. Online đã trả 100k ----------
  const kB = khach[2];
  const oldB = await datCoc(kB, '10:00', { online: true, coc: 100000 });
  const wB = await taoLuot(kB, oldB);
  const walkB = wB.data?.data?.id;
  await moiVao(kB, walkB); await batDau(walkB);
  const fB = await hoanTat(walkB);
  const bB = await chotBill(walkB);
  ok(`B. Lịch online 100k: tạo ${wB.status}, hoàn tất ${fB.status} (chuyển ${fB.data?.transfer?.deposit}), chốt bill ${bB.status}, còn phải thu ${canPhaiThu(walkB)} (kỳ vọng 0)`,
    wB.status === 201 && fB.data?.transfer?.deposit === 100000 && bB.status === 200 && canPhaiThu(walkB) === 0 && docLich(oldB).status === 'CANCELLED', [wB.data, fB.data, bB.data]);

  // ---------- C. Khách bỏ về ----------
  const kC = khach[3];
  const oldC = await datCoc(kC, '11:00');
  const wC = await taoLuot(kC, oldC);
  const walkC = wC.data?.data?.id;
  const huyTruoc = await khachHuy(kC, oldC);
  const roiDi = await call('PUT', `${A}/${walkC}/cancel`, cskh.token, { initiator: 'CUSTOMER', reason: 'Khách đến thẳng đã rời đi, chưa khám' });
  const dsC = await dsChuyen(kC);
  ok(`C1. Khách bỏ về: hủy lịch cũ khi còn chờ ${huyTruoc.status}; CSKH ghi rời đi ${roiDi.status}; lịch cũ ${docLich(oldC).status}, có lại trong danh sách`,
    huyTruoc.status === 409 && roiDi.status === 200 && docLich(oldC).status === 'CONFIRMED' && dsC.some((x) => x.id === oldC), [huyTruoc.data, roiDi.data]);
  const huySau = await khachHuy(kC, oldC);
  ok(`C2. Sau khi lượt tại quầy đóng, khách tự hủy lịch cũ: ${huySau.status} ${huySau.data?.deposit_outcome || ''} (kỳ vọng 200, không phải TRANSFERRED)`,
    huySau.status === 200 && huySau.data?.deposit_outcome !== 'TRANSFERRED', huySau.data);
  // Bỏ về sau khi bác sĩ đã bắt đầu khám rồi trả về hàng chờ
  const kC2 = khach[4];
  const oldC2 = await datCoc(kC2, '11:30');
  const wC2 = await taoLuot(kC2, oldC2);
  const walkC2 = wC2.data?.data?.id;
  await moiVao(kC2, walkC2); await batDau(walkC2);
  await call('PUT', `${A}/${walkC2}/return-to-queue`, bs.token);
  const roiDi2 = await call('PUT', `${A}/${walkC2}/cancel`, cskh.token, { initiator: 'CUSTOMER', reason: 'Khách chờ lâu nên rời đi, chưa khám xong' });
  ok(`C3. Bác sĩ đã bắt đầu rồi trả về hàng chờ, khách bỏ về (${roiDi2.status}): lịch cũ ${docLich(oldC2).status}, không chuyển cọc`,
    roiDi2.status === 200 && docLich(oldC2).status === 'CONFIRMED' && soLanChuyen(oldC2) === 0, roiDi2.data);

  // ---------- D. Lịch không hợp lệ ----------
  const kD = khach[5];
  const oldD = await datCoc(kD, '13:00');
  const huyD = await khachHuy(kD, oldD);
  const wD = await taoLuot(kD, oldD);
  ok(`D1. Khách đã hủy lịch trước (${huyD.status}) rồi mới đến quầy xin trừ cọc: tạo lượt ${wD.status} (kỳ vọng 400)`, huyD.status === 200 && wD.status === 400, wD.data);
  const kD2 = khach[6];
  const oldKhac = await datCoc(khach[7], '13:30');
  const wD2 = await taoLuot(kD2, oldKhac);
  ok(`D2. Dùng lịch của hồ sơ khác: ${wD2.status} (kỳ vọng 400)`, wD2.status === 400, wD2.data);

  // ---------- E. Hủy / đổi giờ đúng lúc CSKH tạo lượt ----------
  // Lệnh của khách gửi trễ dần (0..400 ms) để có cả vòng khách thắng và vòng CSKH thắng
  const ngay2 = ngayTrong(doctor);
  const ngay3 = ngayTrong(doctor);
  const nguoi = [1, 3, 5, 6, 7].map((i) => khach[i]); // dùng lại khách đã xong các bước trên (vẫn chưa từng khám, hôm nay không còn lượt mở)
  const tre = [0, 100, 200, 300, 400];
  const ms = (n) => new Promise((r) => setTimeout(r, n));
  const dongLuot = (w) => (w.status === 201 ? call('PUT', `${A}/${w.data.data.id}/cancel`, cskh.token, { initiator: 'CUSTOMER', reason: 'Dọn dữ liệu test cuối vòng' }) : null);
  const vong = [];
  for (let i = 0; i < 5; i++) {
    const k = nguoi[i];
    const old = await datCoc(k, ['08:00', '08:30', '09:00', '09:30', '10:00'][i], { ngayHen: ngay2 });
    const [w, h] = await Promise.all([taoLuot(k, old), ms(tre[i]).then(() => khachHuy(k, old))]);
    const st = docLich(old).status;
    const dung = (h.status === 200 && w.status === 400 && st === 'CANCELLED') || (h.status === 409 && w.status === 201 && st === 'CONFIRMED');
    vong.push({ vong: i + 1, tre_ms: tre[i], khach_huy: h.status, tao_luot: w.status, lich_cu: st, dung });
    await dongLuot(w);
  }
  console.table(vong);
  ok(`E1. Khách hủy đúng lúc CSKH tạo lượt (5 vòng, khách thắng ${vong.filter((v) => v.khach_huy === 200).length} / CSKH thắng ${vong.filter((v) => v.tao_luot === 201).length}): luôn chỉ 1 bên thành công`, vong.every((v) => v.dung), vong);
  // Đổi giờ: cả 2 cùng thành công chỉ hợp lệ nếu đổi giờ xong TRƯỚC khi lượt tại quầy được tạo (lịch lúc đó chưa bị giữ)
  const vong2 = [];
  for (let i = 0; i < 5; i++) {
    const k = nguoi[i];
    const old = await datCoc(k, ['10:30', '11:00', '11:30', '13:00', '13:30'][i], { ngayHen: ngay2 });
    const [w, h] = await Promise.all([taoLuot(k, old), ms(tre[i]).then(() => call('PUT', `${A}/${old}/customer-reschedule`, k.token, { appointment_date: ngay2, appointment_time: ['14:00', '14:30', '15:00', '15:30', '16:00'][i] }))]);
    const doiLuc = w.status === 201 ? Number(sql('booking', `SELECT (extract(epoch FROM o."updatedAt") * 1000 - extract(epoch FROM n."createdAt") * 1000)::int FROM "Appointments" o, "Appointments" n WHERE o.id = '${old}' AND n.id = '${w.data.data.id}'`)) : null;
    const dung = (h.status === 409 && w.status === 201) || (h.status === 200 && w.status === 201 && doiLuc < 0) || (h.status === 200 && w.status === 400);
    vong2.push({ vong: i + 1, tre_ms: tre[i], khach_doi_gio: h.status, tao_luot: w.status, doi_gio_truoc_luot_ms: doiLuc, dung });
    await dongLuot(w);
  }
  console.table(vong2);
  ok('E2. Khách đổi giờ đúng lúc CSKH tạo lượt (5 vòng): không có vòng nào đổi được giờ SAU khi lịch đã bị giữ', vong2.every((v) => v.dung), vong2);

  // CSKH bấm dời lịch cũ liên tục đúng lúc bác sĩ hoàn tất khám: lịch vừa hủy (đã chuyển cọc) không được "sống lại"
  const vong3 = [];
  for (let i = 0; i < 4; i++) {
    const old = await datCoc(kA, ['14:00', '14:30', '15:00', '15:30'][i], { ngayHen: ngay3 });
    sql('booking', `UPDATE "Appointments" SET status = 'PENDING' WHERE id = '${old}'`);
    const w = await taoLuot(kA, old);
    const wid = w.data?.data?.id;
    await moiVao(kA, wid); await batDau(wid);
    const [f, ...d] = await Promise.all([hoanTat(wid), ...Array.from({ length: 25 }, (_, j) => ms(j * 12).then(() => call('PUT', `${A}/${old}/reschedule`, cskh.token, { appointment_date: ngay3, appointment_time: '16:30', note: 'test' })))]);
    const st = docLich(old).status;
    vong3.push({ vong: i + 1, hoan_tat: f.status, doi_thanh_cong: d.filter((r) => r.status === 200).length, lich_cu: st, so_lan_chuyen: soLanChuyen(old), dung: f.status === 200 && d.every((r) => r.status === 409) && st === 'CANCELLED' && soLanChuyen(old) === 1 });
  }
  console.table(vong3);
  ok('E3. CSKH dời lịch cũ đúng lúc bác sĩ hoàn tất khám (4 vòng × 25 lần bấm): lịch cũ luôn ở trạng thái đã hủy', vong3.every((v) => v.dung), vong3);

  // ---------- F. Doanh thu ----------
  const dt1 = await revenue();
  const examTang = Number(dt1.exam || 0) - Number(dt0.exam || 0);
  const matCocTang = Number(dt1.forfeited || 0) - Number(dt0.forfeited || 0);
  ok(`F. Doanh thu phí khám hôm nay tăng ${examTang} (kỳ vọng 200.000 = 2 lượt × 100k), mất cọc tăng ${matCocTang} (kỳ vọng 0)`, examTang === 200000 && matCocTang === 0, { dt0, dt1 });

  ketQua.vong_huy_dong_thoi = vong;
  ketQua.vong_doi_gio_dong_thoi = vong2;
  ketQua.vong_doi_luc_hoan_tat = vong3;
  ketQua.doanh_thu = { truoc: dt0, sau: dt1 };
  console.log(`Kết quả: ${ghiKetQua('6-kham-thay-lich', ketQua)}`);
};
