import React, { useState, useEffect, useRef } from 'react';
import { Row, Col, Card, List, Tag, Select, Button, Space, Avatar, Typography, message, Divider, Input, InputNumber, Alert, Radio, Modal, Checkbox, Table, Popconfirm } from 'antd';
import { PrinterOutlined, UserOutlined, DollarOutlined, SolutionOutlined, MedicineBoxOutlined, PercentageOutlined, CheckCircleOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import VoucherProofUpload from '../components/VoucherProofUpload';
import PatientSafetyPanel, { SafetyWarnings } from '../components/PatientSafetyPanel';
import { useLiveRefresh } from '../components/Notifications';
import { openPrint } from '../utils/print';
import { API_BASE } from '../config';

const FIELD = { DERMATOLOGY: 'Da liễu', NUTRITION: 'Dinh dưỡng', COSMETICS: 'Mỹ phẩm' };
const auth = () => ({ headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` } });
// Mã VietQR thu tiền sau khám: tài khoản phòng khám trong frontend-admin/.env (giống frontend-client)
const BANK_ID = import.meta.env.VITE_BANK_ID;
const ACCOUNT_NO = import.meta.env.VITE_ACCOUNT_NO;
const ACCOUNT_NAME = import.meta.env.VITE_ACCOUNT_NAME || '';
const qrUrl = (amount, content) => (BANK_ID && ACCOUNT_NO
  ? `https://img.vietqr.io/image/${BANK_ID}-${ACCOUNT_NO}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(content)}&accountName=${encodeURIComponent(ACCOUNT_NAME)}`
  : null);
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')} ₫`;

const { Title, Text } = Typography;

// Đơn thuốc: [{ product_id, quantity }]; dữ liệu cũ là mảng mã sản phẩm (mỗi mã = 1 sản phẩm)
const toMedicineLines = (list) => (list || []).map(m => (typeof m === 'string' ? { product_id: m, quantity: 1 } : { product_id: m.product_id, quantity: m.quantity || 1 }));

export default function ConsultantCheckoutPage() {
  const [hotLeads, setHotLeads] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [loading, setLoading] = useState(false);
  
  const [packages, setPackages] = useState([]);
  const [products, setProducts] = useState([]); 
  const [spaServices, setSpaServices] = useState([]);

  const [selectedItems, setSelectedItems] = useState({ services: [], packages: [], medicines: [] });
  
  const [voucherCode, setVoucherCode] = useState('');
  const [discountAmount, setDiscountAmount] = useState(0);
  const [appliedVoucher, setAppliedVoucher] = useState(null); // Trạng thái lưu mã đã áp dụng thành công
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [voucherProof, setVoucherProof] = useState(null); // ảnh xác thực khi áp mã cho khách (bắt buộc)
  const [consultHistory, setConsultHistory] = useState([]); // buổi tư vấn chuyên gia khách đã hoàn thành
  // Mục thêm ngoài đơn bác sĩ: cảnh báo theo sàng lọc an toàn của khách; "Thận trọng" phải tick đã tư vấn
  const [safetyWarnings, setSafetyWarnings] = useState([]);
  const [safetyAck, setSafetyAck] = useState(false);
  // Thu chuyển khoản: gắn giao dịch ngân hàng (khách ghi sai nội dung) / xác nhận tay (ngân hàng chưa báo)
  const [linkOpen, setLinkOpen] = useState(false);
  const [openTxs, setOpenTxs] = useState([]);
  const [chosenTxs, setChosenTxs] = useState([]);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualRef, setManualRef] = useState('');
  const waitingId = useRef(null); // lịch đang chờ tiền: tiền về, bill tự chốt => lịch rời danh sách

  const fetchData = async () => {
    try {
      const token = sessionStorage.getItem('admin_token');
      fetch(`${API_BASE}/api/booking/packages`).then(res => res.json()).then(data => setPackages(data.data || []));
      fetch(`${API_BASE}/api/booking/spa-services`).then(res => res.json()).then(data => setSpaServices(data.data || []));
      fetch(`${API_BASE}/api/commerce/products`).then(res => res.json()).then(data => setProducts((data.data || []).filter(item => item.type === 'PRODUCT')));
      
      const res = await axios.get(`${API_BASE}/api/booking/appointments/consultant-queues`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (res.data.data) {
        const leads = res.data.data.hotLeads || [];
        setHotLeads(leads);
        // Ngân hàng báo tiền về, hệ thống đã tự chốt bill đang chờ
        if (waitingId.current && !leads.some((l) => l.id === waitingId.current)) {
          const aptId = waitingId.current;
          waitingId.current = null;
          setSelectedCustomer((cur) => (cur?.id === aptId ? null : cur));
          showPrint(aptId, 'Đã nhận tiền chuyển khoản, bill đã chốt', await overpaidOf(aptId));
        } else {
          // Bill đang chờ chuyển khoản: cập nhật số tiền khách đã chuyển (chuyển thiếu)
          setSelectedCustomer((cur) => {
            const fresh = cur?.pending_transfer && leads.find((l) => l.id === cur.id);
            return fresh?.pending_transfer ? { ...cur, pending_transfer: { ...cur.pending_transfer, ...fresh.pending_transfer } } : cur;
          });
        }
      }
    } catch (error) { console.error('Lỗi tải dữ liệu', error); }
  };

  useEffect(() => { fetchData(); }, []);
  useLiveRefresh(['appointments', 'bank'], fetchData);

  // Hủy mã nếu giỏ hàng thay đổi
  useEffect(() => {
    if (appliedVoucher) {
       setDiscountAmount(0);
       setAppliedVoucher(null);
       setVoucherCode('');
       message.info('Giỏ hàng thay đổi, hệ thống đã gỡ mã giảm giá để tính toán lại.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItems.services, selectedItems.packages, selectedItems.medicines]);

  // Bill tự chốt khi tiền về: khách chuyển thừa thì giao dịch ghi "Chuyển thừa X đ" ở Đối soát
  const overpaidOf = async (aptId) => {
    try {
      const res = await axios.get(`${API_BASE}/api/booking/bank-transactions`, { ...auth(), params: { status: 'OPEN' } });
      const tx = (res.data.data || []).find((t) => t.status === 'OVERPAID' && t.code_type === 'CHECKOUT' && t.matched_id === aptId);
      return tx ? Number((String(tx.reason || '').match(/thừa ([\d.]+)/) || [])[1]?.replace(/\./g, '') || 0) : 0;
    } catch { return 0; }
  };

  const showPrint = (aptId, title = 'Đã chốt bill', excess = 0) => Modal.confirm({
    title, icon: <PrinterOutlined />, okText: 'In phiếu thanh toán', cancelText: 'Đóng',
    content: (
      <div>
        {excess > 0 && <Alert className="mb-2" type="warning" showIcon message={`Khách chuyển thừa ${vnd(excess)}`} description="Hoàn phần dư cho khách ở trang Đối soát & hoàn tiền (giao dịch có nhãn Chuyển thừa)." />}
        In phiếu thanh toán đưa khách. Cần đơn thuốc thì <Button type="link" className="p-0" onClick={() => openPrint('prescription', aptId)}>in đơn thuốc</Button>.
      </div>
    ),
    onOk: () => openPrint('invoice', aptId),
  });

  const handleSelectCustomer = (customer) => {
    setSelectedCustomer(customer);
    waitingId.current = customer.pending_transfer ? customer.id : null;
    setSafetyWarnings([]);
    setSafetyAck(false);
    setDiscountAmount(0); 
    setVoucherCode('');
    setAppliedVoucher(null);
    setVoucherProof(null);
    setPaymentMethod('CASH');
    setConsultHistory([]);
    // Lịch sử tư vấn chuyên gia: CSKH đối chiếu với lịch sử khách cho xem để áp voucher ưu đãi khám sau tư vấn
    axios.get(`${API_BASE}/api/booking/consultations`, { headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` }, params: { customer_id: customer.customer_id } })
      .then((res) => setConsultHistory((res.data.data || []).filter((c) => c.status === 'COMPLETED')))
      .catch(() => {});
    // Bill đang chờ chuyển khoản: hiện lại đúng các mục đã lập
    const p = customer.pending_transfer;
    setSelectedItems({
      services: p ? p.selected_services || [] : customer.prescribed_services || [],
      packages: p ? p.selected_packages || [] : customer.prescribed_packages || [],
      medicines: toMedicineLines(p ? p.selected_medicines : customer.prescribed_medicines)
    });
  };

  // Mục CSKH thêm ngoài đơn bác sĩ => kiểm tra an toàn theo sàng lọc của khách (server kiểm tra lại khi chốt)
  const doctorMeds = selectedCustomer?.doctor_medicines || [];
  const added = selectedCustomer ? {
    services: selectedItems.services.filter((x) => !(selectedCustomer.prescribed_services || []).includes(x)),
    packages: selectedItems.packages.filter((x) => !(selectedCustomer.prescribed_packages || []).includes(x)),
    medicines: selectedItems.medicines.map((m) => m.product_id).filter((x) => !doctorMeds.includes(x)),
  } : { services: [], packages: [], medicines: [] };
  const hasAdded = added.services.length + added.packages.length + added.medicines.length > 0;
  const addedKey = JSON.stringify(added);
  const [screenTick, setScreenTick] = useState(0); // CSKH vừa xác nhận sàng lọc => kiểm tra lại
  useEffect(() => {
    if (!selectedCustomer?.patient_profile_id || !hasAdded) { setSafetyWarnings([]); return; }
    axios.post(`${API_BASE}/api/booking/safety/check`, {
      patient_profile_id: selectedCustomer.patient_profile_id, spa_services: added.services, treatment_package: added.packages[0] || null,
      prescriptions: added.medicines.map((product_id) => ({ product_id })),
    }, auth()).then((r) => { setSafetyWarnings(r.data.data || []); setSafetyAck(false); }).catch(() => setSafetyWarnings([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addedKey, selectedCustomer?.id, screenTick]);
  const contraindicated = safetyWarnings.some((w) => w.severity === 'CONTRAINDICATED');
  const notScreened = safetyWarnings.some((w) => w.code === 'NOT_SCREENED');
  const needAck = safetyWarnings.some((w) => w.severity === 'CAUTION' && w.code !== 'NOT_SCREENED');
  // Thuốc cần bác sĩ kê chỉ hiện khi bác sĩ đã kê trong lần khám này
  const sellable = products.filter((p) => !p.is_prescription || doctorMeds.includes(p.id));
  const pending = selectedCustomer?.pending_transfer || null;
  const received = Number(pending?.received_amount || 0);                    // khách đã chuyển thiếu cho bill này
  const remaining = Math.max(0, Number(pending?.amount || 0) - received);     // còn phải chuyển

  // Thu chuyển khoản: gắn giao dịch / xác nhận tay / bỏ bill chờ
  const transferAct = async (path, body = {}) => {
    setLoading(true);
    try {
      const res = await axios.put(`${API_BASE}/api/booking/appointments/${selectedCustomer.id}/checkout/${path}`, body, auth());
      message.success(res.data.message);
      if (path === 'cancel-transfer') {
        waitingId.current = null;
        setSelectedCustomer({ ...selectedCustomer, pending_transfer: null });
      } else {
        const aptId = selectedCustomer.id;
        waitingId.current = null;
        setSelectedCustomer(null);
        showPrint(aptId, 'Đã chốt bill', Number(res.data.excess || 0));
      }
      setLinkOpen(false); setManualOpen(false);
      fetchData();
    } catch (error) { message.error(error.response?.data?.message || 'Thao tác thất bại'); }
    finally { setLoading(false); }
  };
  const openLink = async () => {
    setChosenTxs(pending?.received_tx_ids || []); // khoản khách đã chuyển thiếu cho bill này: chọn sẵn
    setLinkOpen(true);
    try {
      const res = await axios.get(`${API_BASE}/api/booking/bank-transactions`, { ...auth(), params: { status: 'OPEN' } });
      setOpenTxs((res.data.data || []).filter((t) => ['UNMATCHED', 'PARTIAL'].includes(t.status)));
    } catch { message.error('Không tải được giao dịch ngân hàng'); }
  };

  // Tiền theo từng nhóm — voucher có phạm vi riêng chỉ giảm trên nhóm tương ứng
  const getScopeValues = () => {
    const sum = (ids, list, priceOf) => ids.reduce((s, id) => { const item = list.find(x => x.id === id); return item ? s + Number(priceOf(item)) : s; }, 0);
    return {
      SPA_SERVICE: sum(selectedItems.services, spaServices, i => i.price),
      TREATMENT_PACKAGE: sum(selectedItems.packages, packages, i => i.promotional_price || i.price),
      PRODUCT: selectedItems.medicines.reduce((s, m) => {
        const product = products.find(p => p.id === m.product_id);
        return product ? s + Number(product.price) * m.quantity : s;
      }, 0),
    };
  };

  // Phí khám = tiền cọc lúc đặt lịch (server trả về exam_fee); tổng hóa đơn = phí khám + dịch vụ/sản phẩm
  const getSubtotal = () => {
    const scopes = getScopeValues();
    return Number(selectedCustomer?.exam_fee || 0) + scopes.SPA_SERVICE + scopes.TREATMENT_PACKAGE + scopes.PRODUCT;
  };

  const handleApplyVoucher = async () => {
    if (!voucherCode.trim()) return;
    try {
      const token = sessionStorage.getItem('admin_token');
      const res = await axios.post(`${API_BASE}/api/commerce/promotions/apply`, {
        code: voucherCode,
        order_value: getSubtotal(),
        scope_values: getScopeValues(),
        customer_id: selectedCustomer?.customer_id // Kiểm tra khách đã dùng mã này chưa
      }, { headers: { Authorization: `Bearer ${token}` } });
      const amount = res.data.data.discount_amount;
      setDiscountAmount(amount);
      setAppliedVoucher({ code: voucherCode.toUpperCase(), amount }); // Lưu trạng thái thành công
      message.success('Áp dụng mã giảm giá thành công!');
    } catch (error) {
      message.error(error.response?.data?.message || 'Mã giảm giá không hợp lệ');
      setDiscountAmount(0);
      setAppliedVoucher(null);
    }
  };

  const handleSubmitCheckout = async () => {
    if (appliedVoucher && !voucherProof) return message.warning('Áp mã cho khách phải tải ảnh xác thực');
    setLoading(true);
    try {
      const token = sessionStorage.getItem('admin_token');
      // Server tự tính lại tổng tiền và kiểm tra lại voucher, không gửi số tiền lên
      const res = await axios.put(`${API_BASE}/api/booking/appointments/${selectedCustomer.id}/checkout`, {
        selected_services: selectedItems.services,
        selected_packages: selectedItems.packages,
        selected_medicines: selectedItems.medicines,
        voucher_code: appliedVoucher ? appliedVoucher.code : null, // Gửi đúng mã đã được xác nhận
        voucher_proof_url: appliedVoucher ? voucherProof : null,
        safety_ack: safetyAck,
        payment_method: paymentMethod
      }, { headers: { 'Authorization': `Bearer ${token}` } });

      if (res.status === 202) {
        // Chuyển khoản: bill chờ tiền về, đưa khách mã VietQR
        message.info(res.data.message);
        waitingId.current = selectedCustomer.id;
        setSelectedCustomer({ ...selectedCustomer, pending_transfer: { ...res.data.transfer, selected_services: selectedItems.services, selected_packages: selectedItems.packages, selected_medicines: selectedItems.medicines, created_at: new Date().toISOString() } });
        fetchData(); // khách có thể đã chuyển thiếu cho bill trước đó (cùng mã HD)
        return;
      }
      message.success(`Chốt Sale thành công! Đã thu: ${Number(res.data.bill?.amount_due_now || 0).toLocaleString('vi-VN')} ₫`);
      showPrint(selectedCustomer.id);
      setSelectedCustomer(null);
      fetchData();
    } catch (error) { message.error(error.response?.data?.message || 'Lỗi khi chốt hóa đơn!'); }
    finally { setLoading(false); }
  };

  const examFee = Number(selectedCustomer?.exam_fee || 0);
  const depositPaid = Number(selectedCustomer?.deposit_paid || 0);
  const consultCredit = Number(selectedCustomer?.consult_credit || 0); // cọc buổi tư vấn chuyên gia, trừ vào phí khám
  const subtotal = getSubtotal();
  const finalTotal = Math.max(0, subtotal - discountAmount);
  const amountDue = Math.max(0, finalTotal - depositPaid - consultCredit);

  return (
    <Row gutter={16} className="h-[85vh]">
      <Col span={7} className="h-full">
        <Card title={`Khách Chờ Chốt Sale (${hotLeads.length})`} variant="borderless" className="h-full shadow-sm" styles={{ body: { padding: 0, height: 'calc(100% - 55px)', overflowY: 'auto' } }}>
          <List
            itemLayout="horizontal" dataSource={hotLeads} locale={{ emptyText: 'Không có khách chờ thanh toán.' }}
            renderItem={(item) => (
              <List.Item onClick={() => handleSelectCustomer(item)} className={`cursor-pointer px-4 py-3 border-b border-gray-100 hover:bg-green-50 ${selectedCustomer?.id === item.id ? 'bg-green-100 border-l-4 border-l-green-500' : ''}`}>
                <List.Item.Meta
                  avatar={<Avatar icon={<UserOutlined />} className="bg-green-500" />}
                  title={<b className="text-gray-800">{item.customer_name}</b>}
                  description={<Tag color="success" className="mt-1">Vừa ra khỏi phòng khám</Tag>}
                />
              </List.Item>
            )}
          />
        </Card>
      </Col>

      <Col span={17} className="h-full">
        <Card variant="borderless" className="h-full shadow-sm flex flex-col" styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%' } }}>
          {!selectedCustomer ? (
            <div className="flex-1 flex flex-col items-center justify-center text-gray-400">
              <DollarOutlined className="text-6xl mb-4 text-gray-200" />
              <Title level={4} type="secondary">Chưa chọn khách hàng</Title>
              <Text>Chọn khách hàng để xem toa bác sĩ và tính tiền.</Text>
            </div>
          ) : (
            <div className="flex-1 flex flex-col h-full overflow-hidden">
              <div className="p-4 border-b border-gray-200 bg-gray-50 flex justify-between items-start">
                <Space size="middle" align="start">
                  <Avatar size={50} icon={<UserOutlined />} className="bg-green-600 mt-1" />
                  <div>
                    <Title level={4} className="m-0 text-gray-800">{selectedCustomer.customer_name}</Title>
                    <Text type="secondary">SĐT: {selectedCustomer.customer_phone}</Text>
                    <div className="mt-2 text-sm text-gray-600">
                        <Text strong>Chẩn đoán của BS:</Text> {selectedCustomer.diagnosis || 'Không có'}
                    </div>
                  </div>
                </Space>
                <Space direction="vertical" align="end">
                  <Tag color="purple" className="text-sm px-3 py-1"><SolutionOutlined/> Trạng thái: Chốt Hóa Đơn</Tag>
                  <Button size="small" icon={<PrinterOutlined />} onClick={() => openPrint('prescription', selectedCustomer.id)}>In đơn thuốc của bác sĩ</Button>
                </Space>
              </div>

              <div className="flex-1 p-6 overflow-y-auto flex gap-6">
                 <div className="flex-1 min-w-0">
                    <Title level={5} className="text-blue-700 border-b pb-2"><MedicineBoxOutlined/> Giỏ hàng / Dịch vụ</Title>
                    
                    <div className="mb-4">
                       <Text strong className="block mb-2 text-gray-700">1. Dịch vụ Spa (Làm ngay)</Text>
                       <Select
                          mode="multiple" className="w-full" placeholder="-- Chọn thêm dịch vụ --"
                          value={selectedItems.services} onChange={(vals) => setSelectedItems(prev => ({...prev, services: vals}))}
                       >
                          {spaServices.map(s => (
                             <Select.Option key={s.id} value={s.id}>{s.name} - <span className="text-red-500 font-medium">{Number(s.price).toLocaleString('vi-VN')}đ</span></Select.Option>
                          ))}
                       </Select>
                    </div>

                    <div className="mb-4">
                       <Text strong className="block mb-2 text-gray-700">2. Gói Lộ Trình (VIP)</Text>
                       <Select
                          mode="multiple" className="w-full" placeholder="-- Chọn thêm gói --"
                          value={selectedItems.packages} onChange={(vals) => setSelectedItems(prev => ({...prev, packages: vals}))}
                       >
                          {packages.map(p => (
                             <Select.Option key={p.id} value={p.id}>{p.name} - <span className="text-red-500 font-medium">{Number(p.promotional_price || p.price).toLocaleString('vi-VN')}đ</span></Select.Option>
                          ))}
                       </Select>
                    </div>

                    <div className="mb-4">
                       <Text strong className="block mb-2 text-gray-700">3. Dược Mỹ Phẩm (Mang về)</Text>
                       <Select
                          mode="multiple" className="w-full" placeholder="-- Chọn thêm sản phẩm --"
                          value={selectedItems.medicines.map(m => m.product_id)}
                          onChange={(ids) => setSelectedItems(prev => ({
                             ...prev,
                             // giữ số lượng của sản phẩm đã chọn, sản phẩm mới mặc định 1
                             medicines: ids.map(id => prev.medicines.find(m => m.product_id === id) || { product_id: id, quantity: 1 })
                          }))}
                       >
                          {sellable.map(p => (
                             <Select.Option key={p.id} value={p.id}>{p.name} - <span className="text-red-500 font-medium">{Number(p.price).toLocaleString('vi-VN')}đ</span>{p.is_prescription ? ' (thuốc bác sĩ kê)' : ''}</Select.Option>
                          ))}
                       </Select>

                       {/* Số lượng từng sản phẩm, đối chiếu tồn kho */}
                       {selectedItems.medicines.map(m => {
                          const product = products.find(p => p.id === m.product_id);
                          const stock = Number(product?.stock_quantity || 0);
                          return (
                             <div key={m.product_id} className="flex items-center justify-between gap-3 mt-2 px-3 py-2 bg-gray-50 rounded border border-gray-100">
                                <div className="min-w-0">
                                   <Text className="block truncate">{product?.name || 'Sản phẩm không còn bán'}</Text>
                                   <Text type={m.quantity > stock ? 'danger' : 'secondary'} className="text-xs">
                                      Còn {stock} trong kho{m.quantity > stock ? ' — không đủ hàng' : ''}
                                   </Text>
                                   {!doctorMeds.includes(m.product_id) && <Tag color="orange" className="ml-2 text-xs">Thêm ngoài đơn BS</Tag>}
                                </div>
                                <InputNumber
                                   min={1} max={20} value={m.quantity} addonAfter="SL" style={{ width: 120 }}
                                   onChange={(qty) => setSelectedItems(prev => ({
                                      ...prev,
                                      medicines: prev.medicines.map(x => x.product_id === m.product_id ? { ...x, quantity: qty || 1 } : x)
                                   }))}
                                />
                             </div>
                          );
                       })}
                    </div>

                    {/* Mục thêm ngoài đơn bác sĩ: sàng lọc + cảnh báo an toàn */}
                    {hasAdded && (
                       <div className="mb-4 p-3 rounded border border-amber-200 bg-amber-50">
                          <Text strong className="block mb-2 text-amber-800">4. Sàng lọc an toàn cho mục thêm ngoài đơn bác sĩ</Text>
                          {notScreened && selectedCustomer.patient_profile_id && (
                             <div className="mb-2"><PatientSafetyPanel patientProfileId={selectedCustomer.patient_profile_id} onSaved={() => setScreenTick((n) => n + 1)} /></div>
                          )}
                          {safetyWarnings.filter((w) => w.code !== 'NOT_SCREENED').length > 0
                             ? <SafetyWarnings warnings={safetyWarnings.filter((w) => w.code !== 'NOT_SCREENED')} />
                             : !notScreened && <Text type="secondary" className="text-xs">Không có cảnh báo với tình trạng khách đã khai hôm nay.</Text>}
                          {contraindicated && <Alert type="error" showIcon className="mb-2" message="Có mục chống chỉ định với khách: bỏ mục đó, hoặc nhờ bác sĩ chỉ định." />}
                          {needAck && !contraindicated && <Checkbox checked={safetyAck} onChange={(e) => setSafetyAck(e.target.checked)}>Đã tư vấn khách các lưu ý thận trọng ở trên</Checkbox>}
                       </div>
                    )}
                 </div>

                 <div className="w-[350px] bg-gray-50 border border-gray-200 rounded-lg p-5 flex flex-col">
                    <Title level={5} className="text-gray-800 border-b pb-2">Tổng kết Hóa đơn</Title>
                    
                    <div className="flex justify-between mb-2 mt-2">
                       <Text>Tiền Dịch vụ/Sản phẩm:</Text>
                       <Text strong>{(subtotal - examFee).toLocaleString('vi-VN')} ₫</Text>
                    </div>

                    <div className="flex justify-between mb-2">
                       <Text>Phí khám bác sĩ:</Text>
                       <Text strong>{examFee > 0 ? `${examFee.toLocaleString('vi-VN')} ₫` : 'Miễn phí (khách cũ)'}</Text>
                    </div>

                    <div className="flex justify-between mb-4 border-t border-gray-200 pt-2">
                       <Text>Tạm tính:</Text>
                       <Text strong>{subtotal.toLocaleString('vi-VN')} ₫</Text>
                    </div>

                    <div className="mb-3 p-2 rounded border border-purple-200 bg-purple-50">
                       <Text strong className="block mb-1">Lịch sử tư vấn chuyên gia</Text>
                       {consultHistory.length === 0 ? (
                          <Text type="secondary" className="text-xs">Khách chưa có buổi tư vấn chuyên gia hoàn thành.</Text>
                       ) : consultHistory.map((c) => (
                          <div key={c.id} className="text-xs leading-5">
                             {dayjs(c.appointment_date).format('DD/MM/YYYY')} · {FIELD[c.consult_field] || c.consult_field} · {c.expert_name}
                             {c.recommend_exam && <Tag color="purple" className="ml-1">Chuyên gia khuyên đi khám</Tag>}
                          </div>
                       ))}
                       {consultHistory.length > 0 && <Text type="secondary" className="block text-xs mt-1">Đối chiếu với lịch sử khách cho xem trên điện thoại, rồi áp mã ưu đãi nội bộ và chụp ảnh làm xác thực.</Text>}
                    </div>

                    <div className="mb-4">
                       <Text className="block mb-1"><PercentageOutlined/> Mã giảm giá:</Text>
                       <Space.Compact className="w-full">
                          <Input 
                            placeholder="Nhập mã voucher..." 
                            value={voucherCode} 
                            allowClear
                            onChange={e => {
                               const val = e.target.value.toUpperCase();
                               setVoucherCode(val);
                               if (!val) {
                                  setDiscountAmount(0);
                                  setAppliedVoucher(null);
                               }
                            }} 
                          />
                          <Button type="primary" onClick={handleApplyVoucher}>Áp dụng</Button>
                       </Space.Compact>
                       
                       {/* HIỂN THỊ RÕ RÀNG TRẠNG THÁI MÃ KHI THÀNH CÔNG */}
                       {appliedVoucher && (
                          <Alert 
                            message={<span className="font-bold">{appliedVoucher.code}</span>} 
                            description={`Đã giảm: ${appliedVoucher.amount.toLocaleString('vi-VN')} ₫`} 
                            type="success" 
                            showIcon 
                            icon={<CheckCircleOutlined />} 
                            className="mt-3 py-1 px-3" 
                          />
                       )}
                       {appliedVoucher && <div className="mt-2"><VoucherProofUpload value={voucherProof} onChange={setVoucherProof} /></div>}
                    </div>

                    <Divider className="my-2"/>

                    <div className="flex justify-between mb-2">
                       <Text>Tổng hóa đơn:</Text>
                       <Text strong>{finalTotal.toLocaleString('vi-VN')} ₫</Text>
                    </div>
                    {depositPaid > 0 && (
                       <div className="flex justify-between mb-2 text-green-600">
                          <Text className="text-green-600">
                            {Number(selectedCustomer?.transferred_deposit || 0) > 0 && selectedCustomer?.transfer_from
                              ? `Cọc chuyển từ lịch ${selectedCustomer.transfer_from.appointment_time} ${selectedCustomer.transfer_from.appointment_date.split('-').reverse().join('/')}:`
                              : 'Đã cọc khi đặt lịch:'}
                          </Text>
                          <Text strong className="text-green-600">- {depositPaid.toLocaleString('vi-VN')} ₫</Text>
                       </div>
                    )}
                    {consultCredit > 0 && (
                       <div className="flex justify-between mb-2 text-green-600">
                          <Text className="text-green-600">Cọc buổi tư vấn chuyên gia:</Text>
                          <Text strong className="text-green-600">- {consultCredit.toLocaleString('vi-VN')} ₫</Text>
                       </div>
                    )}

                    <div className="flex justify-between mb-4 bg-blue-50 p-3 border border-blue-200 rounded">
                       <Text strong className="text-blue-700 text-lg">TỔNG CẦN THU:</Text>
                       <Text strong className="text-2xl text-blue-700">{amountDue.toLocaleString('vi-VN')} ₫</Text>
                    </div>

                    {pending ? (
                       <div className="mt-auto p-3 rounded border border-blue-300 bg-white text-center space-y-2">
                          <Text strong className="block text-blue-700">{received > 0 ? 'Chờ khách chuyển phần còn thiếu' : 'Chờ khách chuyển khoản'}</Text>
                          {received > 0 && (remaining > 0
                             ? <Alert type="warning" showIcon className="text-left" message={`Khách đã chuyển ${vnd(received)}, còn thiếu ${vnd(remaining)}`}
                                 description="Đưa khách mã QR bên dưới để chuyển phần còn thiếu, cùng nội dung. Tiền về đủ thì hệ thống tự cộng các khoản và chốt bill." />
                             : <Alert type="info" showIcon className="text-left" message={`Khách đã chuyển đủ ${vnd(received)}`}
                                 description="Bill đổi sau khi khách chuyển nên chưa tự chốt. Bấm nút chọn giao dịch bên dưới để chốt." />)}
                          {remaining > 0 && (qrUrl(remaining, pending.content || `HD ${pending.code}`)
                             ? <img alt="VietQR" className="mx-auto w-48 h-48 object-contain" src={qrUrl(remaining, pending.content || `HD ${pending.code}`)} />
                             : <Alert type="warning" showIcon message="Chưa cấu hình tài khoản nhận (VITE_BANK_ID, VITE_ACCOUNT_NO) nên không hiện mã QR" />)}
                          {received > 0
                             ? <div>Bill: {vnd(pending.amount)} · Còn phải chuyển: <b className="text-lg">{vnd(remaining)}</b></div>
                             : <div>Số tiền: <b className="text-lg">{vnd(pending.amount)}</b></div>}
                          <div>Nội dung: <Text strong copyable>{pending.content || `HD ${pending.code}`}</Text></div>
                          <Text type="secondary" className="block text-xs">Ngân hàng báo tiền về đúng nội dung, đủ tiền thì hệ thống tự chốt bill (tạo buổi dịch vụ, đơn mỹ phẩm) và báo ở đây.</Text>
                          <Space direction="vertical" className="w-full">
                             <Button block onClick={openLink}>Khách chuyển sai nội dung hoặc thiếu tiền: chọn giao dịch</Button>
                             <Button block onClick={() => { setManualRef(''); setManualOpen(true); }}>Ngân hàng chưa báo: xác nhận tay</Button>
                             <Popconfirm title="Bỏ bill chờ chuyển khoản? (để thu tiền mặt hoặc sửa bill)" onConfirm={() => transferAct('cancel-transfer')}>
                                <Button block danger loading={loading}>Bỏ bill chờ</Button>
                             </Popconfirm>
                          </Space>
                       </div>
                    ) : (
                       <>
                          <div className="mb-6">
                             <Text className="block mb-1">Hình thức thu:</Text>
                             <Radio.Group value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)} optionType="button" buttonStyle="solid">
                                <Radio.Button value="CASH">Tiền mặt</Radio.Button>
                                <Radio.Button value="VIETQR">Chuyển khoản</Radio.Button>
                             </Radio.Group>
                             {paymentMethod === 'VIETQR' && <Text type="secondary" className="block text-xs mt-1">Hiện mã VietQR cho khách. Bill chỉ chốt khi ngân hàng báo tiền về (hoặc CSKH gắn giao dịch / xác nhận tay để quản lý đối chiếu).</Text>}
                          </div>

                          <Button type="primary" size="large" block className="mt-auto bg-green-600 hover:bg-green-500" loading={loading}
                             disabled={(!!appliedVoucher && !voucherProof) || contraindicated || notScreened || (needAck && !safetyAck)} onClick={handleSubmitCheckout}>
                             {paymentMethod === 'VIETQR' && amountDue > 0 ? 'LẬP BILL & HIỆN MÃ CHUYỂN KHOẢN' : 'XÁC NHẬN & THANH TOÁN'}
                          </Button>
                          {(contraindicated || notScreened || (needAck && !safetyAck)) && <Text type="danger" className="block text-xs mt-1">Xử lý phần sàng lọc an toàn (mục 4) trước khi chốt.</Text>}
                       </>
                    )}
                 </div>
              </div>
            </div>
          )}
        </Card>
      </Col>

      <Modal title="Gắn giao dịch ngân hàng vào bill" open={linkOpen} onCancel={() => setLinkOpen(false)} cancelText="Đóng" width={760}
        okText="Chốt bill theo giao dịch đã chọn" okButtonProps={{ loading, disabled: !chosenTxs.length }} onOk={() => transferAct('confirm-transfer', { tx_ids: chosenTxs })}>
        <p className="text-sm text-gray-500 mb-2">Khoản tiền vào ngân hàng đã báo nhưng không tự khớp (khách ghi sai nội dung, chuyển thiếu rồi chuyển thêm, chuyển 2 lần). Khoản khách đã chuyển thiếu cho bill này được chọn sẵn. Tổng tiền chọn phải đủ {vnd(pending?.amount)}; chọn thừa thì phần dư hoàn ở Đối soát.</p>
        <Table rowKey="id" size="small" dataSource={openTxs} pagination={{ pageSize: 8 }}
          rowSelection={{ selectedRowKeys: chosenTxs, onChange: (keys) => setChosenTxs(keys.slice(0, 3)) }}
          columns={[
            { title: 'Thời gian', dataIndex: 'received_at', render: (v) => dayjs(v).format('HH:mm DD/MM') },
            { title: 'Số tiền', dataIndex: 'amount', align: 'right', render: (v) => <b>{vnd(v)}</b> },
            { title: 'Nội dung', dataIndex: 'content' },
            { title: 'Tình trạng', dataIndex: 'reason', render: (v) => <span className="text-xs">{v}</span> },
          ]} />
      </Modal>

      <Modal title="Xác nhận tay khoản chuyển khoản" open={manualOpen} onCancel={() => setManualOpen(false)} cancelText="Đóng"
        okText="Chốt bill" okButtonProps={{ loading }} onOk={() => transferAct('confirm-transfer', { bank_ref: manualRef })}>
        <Alert type="warning" showIcon className="mb-3" message="Chỉ dùng khi đã thấy tiền vào tài khoản phòng khám mà ngân hàng chưa báo về hệ thống"
          description="Bill được chốt ngay; khoản thu nằm ở mục chờ quản lý đối chiếu sao kê. Ngân hàng báo sau đúng nội dung và số tiền thì tự khớp." />
        <p className="text-sm mb-2">Số tiền: <b>{vnd(pending?.amount)}</b> · Nội dung: <b>{pending?.content || `HD ${pending?.code}`}</b></p>
        <Input maxLength={50} placeholder="Mã giao dịch trên app ngân hàng (bắt buộc)" value={manualRef} onChange={(e) => setManualRef(e.target.value)} />
      </Modal>
    </Row>
  );
}