const { BankTransaction } = require('../models');

// Sổ giao dịch ngân hàng: ghi lại mọi khoản tiền vào, kể cả khoản không khớp được lịch nào (cần nhân viên xử lý)

// SePay có thể gửi lại cùng 1 giao dịch
const isDuplicateTransaction = async (externalId) => (externalId ? !!(await BankTransaction.findOne({ where: { external_id: String(externalId) } })) : false);

const recordTransaction = ({ externalId, amount, content, receivedAt, code_type, code, matched_id, status, reason, customer_id, referenceCode }) => BankTransaction.create({
  external_id: externalId ? String(externalId) : null,
  amount,
  content: String(content || '').slice(0, 500),
  code_type, code, matched_id, status, reason,
  customer_id: customer_id || null,
  reference_code: referenceCode ? String(referenceCode).slice(0, 50) : null,
  received_at: receivedAt ? new Date(receivedAt) : new Date(),
});

// Tiền vào chưa xử lý (thiếu, thừa, chưa khớp) quá số ngày này thì báo quản lý (chuông + nhãn ở trang Đối soát)
const STALE_DAYS = Number(process.env.BANK_STALE_DAYS) || 7;
const staleBefore = () => new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000);

module.exports = { isDuplicateTransaction, recordTransaction, STALE_DAYS, staleBefore };
