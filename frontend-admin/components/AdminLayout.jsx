import React, { useState, useEffect, useRef } from 'react';
import { Layout, Menu, Button, theme, Dropdown, Space, Avatar, Modal, Descriptions, Tag, Input, Popconfirm, message, Switch, Drawer, Grid, Badge, Radio, Checkbox, Image } from 'antd';
import {
  MenuFoldOutlined, MenuUnfoldOutlined, DashboardOutlined, UserOutlined, CalendarOutlined,
  LogoutOutlined, AppstoreOutlined, ExperimentOutlined, LineChartOutlined, TeamOutlined, GlobalOutlined, AppstoreAddOutlined,
  ScheduleOutlined, SolutionOutlined, PhoneOutlined, PlayCircleOutlined, DollarOutlined, TagsOutlined, 
  PercentageOutlined, DownOutlined, UpOutlined, SendOutlined, MessageOutlined, RollbackOutlined, FileTextOutlined, FieldTimeOutlined, MenuOutlined, WalletOutlined, AccountBookOutlined,
  SettingOutlined, ShopOutlined, HeartOutlined, InboxOutlined, NotificationOutlined, MedicineBoxOutlined, IdcardOutlined, CustomerServiceOutlined, ShoppingCartOutlined, VideoCameraOutlined,
  SafetyOutlined, AuditOutlined, ScanOutlined, PaperClipOutlined, FilePdfOutlined, LoadingOutlined,
  MailOutlined, RobotOutlined, CloseOutlined, HistoryOutlined,
} from '@ant-design/icons';
import { useNavigate, Outlet, useLocation, Navigate } from 'react-router-dom';
import axios from 'axios';
import { io } from 'socket.io-client';
import { TaskProvider, NotificationBell, useTasks } from './Notifications';
import HandbookChat from './HandbookChat';
import { API_BASE, SOCKET_BASE } from '../config';
import { clearWorkState } from '../utils/workState';

const { Header, Sider, Content } = Layout;

// Bọc bộ đếm việc đang chờ (thông báo real-time) cho toàn bộ trang quản trị
// Tệp gửi trong chat CSKH: ảnh (bấm phóng to) / PDF (mở tab mới). Ảnh khách gửi: CSKH đính vào hồ sơ khám sắp tới.
function ChatFiles({ files, onAttach }) {
  if (!files?.length) return null;
  const images = files.filter((f) => f.type !== 'pdf');
  return (
    <div className="mt-1">
      <Image.PreviewGroup>
        <div className="flex flex-wrap gap-1">
          {files.map((f) => (f.type === 'pdf'
            ? <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 bg-white text-gray-700 rounded px-2 py-1 text-xs border max-w-[180px]"><FilePdfOutlined className="text-red-500" /><span className="truncate">{f.name}</span></a>
            : <Image key={f.url} src={f.url} width={88} height={88} className="rounded object-cover" />))}
        </div>
      </Image.PreviewGroup>
      {onAttach && images.length > 0 && <Button size="small" type="link" className="!px-0 !text-xs" onClick={() => onAttach(images.map((f) => f.url))}>Đính kèm vào hồ sơ khám</Button>}
    </div>
  );
}

// Chọn lịch sắp tới của khách để đính ảnh gửi qua chat (bác sĩ xem trước khi khám)
function AttachToRecordModal({ open, customerId, urls, onClose }) {
  const [list, setList] = useState(null);
  const [aptId, setAptId] = useState(null);
  const [picked, setPicked] = useState([]);
  const [saving, setSaving] = useState(false);
  const headers = { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` };
  useEffect(() => {
    if (!open) return;
    setPicked(urls || []); setAptId(null); setList(null);
    axios.get(`${API_BASE}/api/booking/appointments/customer/${customerId}/upcoming`, { headers })
      .then((r) => { setList(r.data.data || []); setAptId(r.data.data?.[0]?.id || null); })
      .catch(() => setList([]));
  }, [open, customerId]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await axios.put(`${API_BASE}/api/booking/appointments/${aptId}/attach-images`, { customer_id: customerId, urls: picked }, { headers });
      message.success(r.data.message); onClose();
    } catch (e) { message.error(e.response?.data?.message || 'Không đính được ảnh'); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} title="Đính ảnh khách gửi vào hồ sơ khám" okText="Đính kèm" cancelText="Đóng" onCancel={onClose} onOk={save} confirmLoading={saving}
      okButtonProps={{ disabled: !aptId || !picked.length }} destroyOnHidden>
      <div className="text-sm text-gray-500 mb-2">Bác sĩ thấy ảnh trong "Xem Lời khai & Hình ảnh da" và tab "Soi da AI" (ghi "Khách gửi qua chat"). Ảnh không được đưa qua AI.</div>
      <Checkbox.Group value={picked} onChange={setPicked} className="flex flex-wrap gap-2 mb-3">
        {(urls || []).map((u) => <Checkbox key={u} value={u}><img src={u} alt="" className="w-16 h-16 object-cover rounded" /></Checkbox>)}
      </Checkbox.Group>
      {list === null ? 'Đang tải lịch hẹn...' : !list.length ? <div className="text-orange-600">Khách chưa có lịch hẹn sắp tới. Tạo lịch trước rồi đính ảnh.</div> : (
        <Radio.Group value={aptId} onChange={(e) => setAptId(e.target.value)} className="flex flex-col gap-1">
          {list.map((a) => (
            <Radio key={a.id} value={a.id}>
              {a.appointment_date.split('-').reverse().join('/')} {a.appointment_time} · {a.online ? 'Khám online' : 'Khám trực tiếp'} <Tag className="ml-1">{a.status}</Tag>{a.images ? <span className="text-xs text-gray-500">đã có {a.images} ảnh</span> : null}
            </Radio>
          ))}
        </Radio.Group>
      )}
    </Modal>
  );
}

export default function AdminLayout() {
  return <TaskProvider><AdminLayoutInner /></TaskProvider>;
}

function AdminLayoutInner() {
  const { countFor } = useTasks();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false; // dưới 768px
  const [isProfileModalVisible, setIsProfileModalVisible] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const { token: { colorBgContainer, borderRadiusLG } } = theme.useToken();

  const handleMenuClick = ({ key }) => navigate(key);
  const handleLogout = () => {
    sessionStorage.removeItem('admin_token');
    sessionStorage.removeItem('admin_user');
    clearWorkState(); // bản nháp khám, ô Hỏi quy trình... của phiên này
    navigate('/login');
  };

  let currentUser = { role: 'GUEST' };
  try {
    const userStr = sessionStorage.getItem('admin_token') ? sessionStorage.getItem('admin_user') : null;
    if (userStr && userStr !== "undefined") currentUser = JSON.parse(userStr);
  } catch (error) { console.error(error); }

  const email = currentUser.email || 'Chưa có email';
  const role = currentUser.role || 'GUEST';
  const fullName = currentUser.Profile?.full_name || currentUser.full_name || 'Chưa cập nhật tên';
  const phone = currentUser.Profile?.phone || currentUser.phone || 'Chưa cập nhật số ĐT';
  const [avatarOverride, setAvatarOverride] = useState(undefined); // ảnh vừa tải lên trong phiên này
  const avatarUrl = avatarOverride !== undefined ? avatarOverride : (currentUser.Profile?.avatar || currentUser.avatar || null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef(null);

  // Tải ảnh đại diện: upload lên Cloudinary (service-media) rồi lưu link vào hồ sơ (PUT /profile/me)
  const handleAvatarUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return message.error('Vui lòng chọn file ảnh');
    if (file.size > 5 * 1024 * 1024) return message.error('Ảnh tối đa 5MB');
    setUploadingAvatar(true);
    try {
      const headers = { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` };
      const formData = new FormData();
      formData.append('image', file);
      const uploadRes = await axios.post(`${API_BASE}/api/media/upload`, formData, { headers });
      await axios.put(`${API_BASE}/api/identity/profile/me`, { avatar: uploadRes.data.url }, { headers });
      sessionStorage.setItem('admin_user', JSON.stringify({ ...currentUser, Profile: { ...(currentUser.Profile || {}), avatar: uploadRes.data.url } }));
      setAvatarOverride(uploadRes.data.url);
      message.success('Đã cập nhật ảnh đại diện');
    } catch (error) {
      message.error(error.response?.data?.message || 'Không tải được ảnh, vui lòng thử lại');
    } finally {
      setUploadingAvatar(false);
    }
  };

  // ==========================================
  // REAL-TIME CHAT LOGIC CHO TƯ VẤN VIÊN
  // ==========================================
  const [chatSocket, setChatSocket] = useState(null);
  const [chatSessions, setChatSessions] = useState([]); 
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [chatInput, setChatInput] = useState('');
  const [chatUploading, setChatUploading] = useState(false);
  const chatFileRef = useRef(null);
  const [attachState, setAttachState] = useState(null); // { customerId, urls } đính ảnh chat vào hồ sơ khám
  const [customers, setCustomers] = useState([]); 
  const [isChatMinimized, setIsChatMinimized] = useState(true); // thu gọn sẵn để không che màn hình làm việc, có tin mới thì tự mở
  const [isReady, setIsReady] = useState(true); 
  const messagesEndRef = useRef(null);
  // Gợi ý trả lời bằng AI (RAG trên kho kiến thức): { sessionId, loading, data: { draft, notes, sources }, error }
  const [replyDraft, setReplyDraft] = useState(null);

  useEffect(() => {
    if (role === 'CONSULTANT') {
      const token = sessionStorage.getItem('admin_token');
      axios.get(`${API_BASE}/api/identity/users/customers`, { headers: { 'Authorization': `Bearer ${token}` } })
        .then(res => setCustomers(res.data?.data || []))
        .catch(err => console.log('Lỗi lấy danh sách khách', err));

      // Server chỉ cho tài khoản CONSULTANT (xác thực bằng token) nhận khách
      const newSocket = io(`${SOCKET_BASE}`, { auth: { token } });
      setChatSocket(newSocket);

      newSocket.on('connect', () => {
         newSocket.emit('consultant_online');
      });

      newSocket.on('new_customer_assigned', (data) => {
         setChatSessions(prev => {
            if (prev.find(s => s.sessionId === data.sessionId)) return prev;
            return [...prev, { ...data, messages: [] }];
         });
         setActiveSessionId(prev => prev ? prev : data.sessionId);
         setIsChatMinimized(false); 
         message.success('CÓ KHÁCH HÀNG MỚI CẦN TƯ VẤN!');
      });

      newSocket.on('receive_message', (data) => {
         setChatSessions(prev => prev.map(s => {
            if (s.sessionId === data.sessionId) {
               return { ...s, messages: [...(s.messages || []), { sender: data.senderType, text: data.content, attachments: data.attachments }] };
            }
            return s;
         }));
         setIsChatMinimized(false); 
      });

      newSocket.on('system_message', (msg) => {
         message.info(msg);
      });

      return () => newSocket.disconnect();
    }
  }, [role, currentUser.id]);

  useEffect(() => {
      if (messagesEndRef.current && !isChatMinimized) {
          messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
      }
  }, [chatSessions, activeSessionId, isChatMinimized]);

  const handleSendReply = () => {
      if (!chatInput.trim() || !activeSessionId || !chatSocket) return;
      const currentSession = chatSessions.find(s => s.sessionId === activeSessionId);
      if (!currentSession) return;

      setChatSessions(prev => prev.map(s => {
         if (s.sessionId === activeSessionId) {
             return { ...s, messages: [...(s.messages || []), { sender: 'CONSULTANT', text: chatInput }] };
         }
         return s;
      }));

      chatSocket.emit('send_message', { sessionId: activeSessionId, content: chatInput });
      setChatInput('');
      setReplyDraft(null);
  };

  // AI soạn nháp theo đoạn chat đang mở; nhân viên xem nguồn, sửa rồi tự bấm gửi (AI không gửi thay)
  const handleSuggestReply = async () => {
      const session = chatSessions.find(s => s.sessionId === activeSessionId);
      if (!session) return;
      const msgs = (session.messages || []).filter(m => m.text).map(m => ({ sender: m.sender === 'CONSULTANT' ? 'CONSULTANT' : 'CUSTOMER', text: m.text }));
      setReplyDraft({ sessionId: activeSessionId, loading: true });
      try {
          const res = await axios.post(`${API_BASE}/api/ai/assist/reply-draft`, { messages: msgs }, { headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` }, timeout: 60000 });
          setReplyDraft({ sessionId: activeSessionId, data: res.data.data });
      } catch (err) {
          setReplyDraft({ sessionId: activeSessionId, error: err.response?.data?.message || 'Không gợi ý được, vui lòng thử lại' });
      }
  };

  // CSKH gửi ảnh / PDF cho khách (tải qua service-media rồi gửi URL qua socket)
  const handleSendFiles = async (e) => {
      const files = Array.from(e.target.files || []).slice(0, 5);
      e.target.value = '';
      if (!files.length || !activeSessionId || !chatSocket) return;
      setChatUploading(true);
      const attachments = [];
      for (const file of files) {
          try {
              const form = new FormData();
              form.append('file', file);
              const res = await fetch(`${API_BASE}/api/media/upload/chat`, { method: 'POST', headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` }, body: form });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.message || 'Không gửi được tệp');
              attachments.push(data);
          } catch (err) { message.error(`${file.name}: ${err.message}`); }
      }
      setChatUploading(false);
      if (!attachments.length) return;
      setChatSessions(prev => prev.map(s => (s.sessionId === activeSessionId ? { ...s, messages: [...(s.messages || []), { sender: 'CONSULTANT', text: '', attachments }] } : s)));
      chatSocket.emit('send_message', { sessionId: activeSessionId, content: '', attachments });
  };

  const handleCloseSession = (sessionId) => {
      const session = chatSessions.find(s => s.sessionId === sessionId);
      if (chatSocket && session) {
          chatSocket.emit('close_session', { sessionId });
      }
      setChatSessions(prev => prev.filter(s => s.sessionId !== sessionId));
      if (activeSessionId === sessionId) {
          setActiveSessionId(null);
      }
  };

  const handleToggleReady = (checked) => {
      setIsReady(checked);
      if (chatSocket) {
          chatSocket.emit('consultant_toggle_status', { isReady: checked });
      }
      if (checked) {
          message.success('Đã BẬT trạng thái Sẵn sàng. Bạn sẽ tiếp tục nhận khách mới.');
      } else {
          message.warning('Đã TẮT nhận khách mới. Bạn có thể nghỉ ngơi!');
      }
  };

  const userMenuItems = [
    { key: 'profile', label: 'Thông tin cá nhân', icon: <UserOutlined />, onClick: () => setIsProfileModalVisible(true) },
    { type: 'divider' },
    { key: 'logout', label: 'Đăng xuất', icon: <LogoutOutlined />, danger: true, onClick: handleLogout },
  ];

  // Chuyên gia thỉnh giảng (EXPERT): quyền hẹp, chỉ có trang lịch tư vấn của mình
  const isExpert = role === 'EXPERT';
  // Menu chia nhóm chức năng theo vai trò. Mỗi nhóm: [tên nhóm, icon, các mục]
  const personal = [
    { key: '/my-schedule', icon: <CalendarOutlined />, label: 'Lịch làm việc của tôi' },
    { key: '/attendance', icon: <FieldTimeOutlined />, label: 'Chấm công' },
    { key: '/my-payslip', icon: <WalletOutlined />, label: 'Phiếu lương' },
  ];
  const MENU_GROUPS = {
    ADMIN: [
      ['Báo cáo', <LineChartOutlined />, [
        { key: '/reports', icon: <LineChartOutlined />, label: 'Báo cáo doanh thu' },
        { key: '/bank-transactions', icon: <DollarOutlined />, label: 'Đối soát & hoàn tiền' },
        { key: '/points-report', icon: <WalletOutlined />, label: 'Điểm GlowSkin' },
        { key: '/returns-report', icon: <RollbackOutlined />, label: 'Hoàn / trả hàng' },
      ]],
      ['Hệ thống', <SettingOutlined />, [
        { key: '/users', icon: <UserOutlined />, label: 'Quản lý người dùng' },
        { key: '/staff-records', icon: <IdcardOutlined />, label: 'Hồ sơ nhân sự' },
        { key: '/email-logs', icon: <MailOutlined />, label: 'Lịch sử email' },
        { key: '/audit-logs', icon: <HistoryOutlined />, label: 'Nhật ký thao tác' },
      ]],
      ['Dịch vụ', <HeartOutlined />, [{ key: '/consultations', icon: <VideoCameraOutlined />, label: 'Tư vấn chuyên gia' }]],
      ['Kho hàng', <InboxOutlined />, [
        { key: '/inventory', icon: <AppstoreOutlined />, label: 'Kho & Sản phẩm' },
        { key: '/materials', icon: <ExperimentOutlined />, label: 'Vật tư & Định mức' },
        { key: '/purchasing', icon: <ShoppingCartOutlined />, label: 'Nhập hàng & Kiểm kho' },
        { key: '/returns', icon: <RollbackOutlined />, label: 'Hàng khách trả (kiểm tra, hàng lỗi)' },
      ]],
      ['Website', <GlobalOutlined />, [{ key: '/content', icon: <GlobalOutlined />, label: 'Quản lý trang' }]],
    ],
    GEN_MANAGER: [
      ['Báo cáo', <LineChartOutlined />, [
        { key: '/reports', icon: <LineChartOutlined />, label: 'Báo cáo doanh thu' },
        { key: '/bank-transactions', icon: <DollarOutlined />, label: 'Đối soát & hoàn tiền' },
        { key: '/points-report', icon: <WalletOutlined />, label: 'Điểm GlowSkin' },
        { key: '/returns-report', icon: <RollbackOutlined />, label: 'Hoàn / trả hàng' },
      ]],
      ['Nhân sự', <TeamOutlined />, [
        { key: '/schedule', icon: <ScheduleOutlined />, label: 'Lịch làm việc' },
        { key: '/attendance-management', icon: <FieldTimeOutlined />, label: 'Chấm công nhân viên' },
        { key: '/staff-records', icon: <IdcardOutlined />, label: 'Hồ sơ nhân sự' },
        { key: '/audit-logs', icon: <HistoryOutlined />, label: 'Nhật ký thao tác' },
      ]],
      ['Lương', <WalletOutlined />, [
        { key: '/salary-rates', icon: <AccountBookOutlined />, label: 'Mức lương ca' },
        { key: '/payroll', icon: <WalletOutlined />, label: 'Bảng lương' },
      ]],
      ['Dịch vụ', <HeartOutlined />, [
        { key: '/spa-services', icon: <TagsOutlined />, label: 'Dịch vụ spa lẻ' },
        { key: '/packages', icon: <AppstoreAddOutlined />, label: 'Gói lộ trình' },
        { key: '/consultations', icon: <VideoCameraOutlined />, label: 'Tư vấn chuyên gia' },
        { key: '/safety-rules', icon: <SafetyOutlined />, label: 'Quy tắc an toàn' },
        { key: '/skin-reviews', icon: <ScanOutlined />, label: 'Xác nhận soi da' },
      ]],
      ['Kho hàng', <InboxOutlined />, [
        { key: '/inventory', icon: <AppstoreOutlined />, label: 'Kho & Sản phẩm' },
        { key: '/materials', icon: <ExperimentOutlined />, label: 'Vật tư & Định mức' },
        { key: '/purchasing', icon: <ShoppingCartOutlined />, label: 'Nhập hàng & Kiểm kho' },
        { key: '/returns', icon: <RollbackOutlined />, label: 'Hàng khách trả (kiểm tra, hàng lỗi)' },
      ]],
      ['Marketing & Website', <NotificationOutlined />, [
        { key: '/promotions', icon: <PercentageOutlined />, label: 'Mã khuyến mãi' },
        { key: '/content', icon: <GlobalOutlined />, label: 'Quản lý trang' },
        { key: '/email-logs', icon: <MailOutlined />, label: 'Lịch sử email' },
      ]],
    ],
    DOCTOR: [
      ['Chuyên môn', <MedicineBoxOutlined />, [
        { key: '/workspace', icon: <TeamOutlined />, label: 'Không gian khám bệnh' },
        { key: '/skin-reviews', icon: <ScanOutlined />, label: 'Xác nhận soi da' },
        { key: '/my-articles', icon: <FileTextOutlined />, label: 'Bài viết của tôi' },
        { key: '/safety-rule-reviews', icon: <AuditOutlined />, label: 'Quy tắc an toàn' },
      ]],
      ['Cá nhân', <IdcardOutlined />, personal],
    ],
    CONSULTANT: [
      ['Chăm sóc khách hàng', <CustomerServiceOutlined />, [
        { key: '/consultant-workspace', icon: <SolutionOutlined />, label: 'Không gian tư vấn' },
        { key: '/appointment-management', icon: <ScheduleOutlined />, label: 'Quản lý lịch hẹn' },
        { key: '/customer-care', icon: <PhoneOutlined />, label: 'Gọi chăm sóc khách' },
        { key: '/consultations', icon: <VideoCameraOutlined />, label: 'Lịch tư vấn chuyên gia' },
        { key: '/customer-profiles', icon: <TeamOutlined />, label: 'Hồ sơ khách hàng' },
        { key: '/consultant-checkout', icon: <DollarOutlined />, label: 'Thu tiền khách' },
        { key: '/bank-transactions', icon: <AccountBookOutlined />, label: 'Đối soát & hoàn tiền' },
      ]],
      ['Cá nhân', <IdcardOutlined />, personal],
    ],
    SALES: [
      ['Bán hàng', <ShoppingCartOutlined />, [
        { key: '/sales-management', icon: <DollarOutlined />, label: 'Quản lý đơn hàng' },
        { key: '/returns', icon: <RollbackOutlined />, label: 'Hoàn / trả hàng' },
        { key: '/purchasing', icon: <InboxOutlined />, label: 'Kho mỹ phẩm (nhận hàng, kiểm kho)' },
      ]],
      ['Cá nhân', <IdcardOutlined />, personal],
    ],
    TECHNICIAN: [
      ['Chuyên môn', <MedicineBoxOutlined />, [
        { key: '/technician-workspace', icon: <PlayCircleOutlined />, label: 'Không gian kỹ thuật' },
        { key: '/materials', icon: <ExperimentOutlined />, label: 'Kiểm vật tư' },
      ]],
      ['Cá nhân', <IdcardOutlined />, personal],
    ],
  };
  // Nhóm thả xuống (bấm để mở / đóng); nhóm chỉ có 1 mục thì hiện thẳng mục đó cho gọn
  const groups = isExpert ? [] : (MENU_GROUPS[role] || []);
  // Số việc đang chờ hiện cạnh từng mục menu (và tổng ở nhóm), tự cập nhật theo thông báo real-time
  const badgeLabel = (label, count) => (count > 0
    ? <span className="flex items-center justify-between gap-2"><span className="truncate">{label}</span><Badge count={count} size="small" overflowCount={99} /></span>
    : label);
  const withBadge = (item) => ({ ...item, label: badgeLabel(item.label, countFor(item.key)) });
  const menuItems = isExpert ? [
    withBadge({ key: '/expert-workspace', icon: <VideoCameraOutlined />, label: 'Lịch tư vấn của tôi' }),
  ] : [
    { key: '/', icon: <DashboardOutlined />, label: 'Tổng quan' },
    ...groups.map(([title, icon, children]) => (children.length === 1 ? withBadge(children[0]) : {
      key: `group-${title}`, icon, label: badgeLabel(title, children.reduce((s, c) => s + countFor(c.key), 0)), children: children.map(withBadge),
    })),
  ];
  // Mở sẵn nhóm chứa trang đang xem
  const activeGroup = groups.find(([, , children]) => children.length > 1 && children.some((c) => c.key === location.pathname));
  const [openKeys, setOpenKeys] = useState(activeGroup ? [`group-${activeGroup[0]}`] : []);
  useEffect(() => {
    if (activeGroup) setOpenKeys((keys) => (keys.includes(`group-${activeGroup[0]}`) ? keys : [...keys, `group-${activeGroup[0]}`]));
  }, [location.pathname]);


  // Chưa đăng nhập (hoặc phiên đã hết hạn và bị xoá) -> về trang đăng nhập
  if (!sessionStorage.getItem('admin_token')) return <Navigate to="/login" replace />;
  // Chuyên gia không vào các trang dành cho nhân viên chính thức (API cũng chặn theo vai trò)
  if (isExpert && location.pathname !== '/expert-workspace') return <Navigate to="/expert-workspace" replace />;

  return (
    <Layout className="min-h-screen relative">
      {/* Máy tính: menu cố định bên trái. Điện thoại: menu là ngăn kéo trượt ra, chọn mục xong tự đóng */}
      {isMobile ? (
        <Drawer open={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} placement="left" size={260} closable={false}
          styles={{ body: { padding: 0 } }}>
          <div className="h-14 flex items-center px-6 font-bold text-xl text-blue-600 border-b">GLOWSKIN ADMIN</div>
          <Menu theme="light" mode="inline" selectedKeys={[location.pathname]} items={menuItems} openKeys={openKeys} onOpenChange={setOpenKeys}
            onClick={(e) => { setMobileMenuOpen(false); handleMenuClick(e); }} className="!border-e-0" />
        </Drawer>
      ) : (
        <Sider trigger={null} collapsible collapsed={collapsed} theme="light" className="shadow-md">
          <div className="h-16 flex items-center justify-center font-bold text-xl text-blue-600 border-b">
            {collapsed ? 'GS' : 'GLOWSKIN ADMIN'}
          </div>
          {/* Thu gọn: nhóm hiện dạng menu bật ra khi rê chuột, không giữ trạng thái mở */}
          <Menu theme="light" mode="inline" selectedKeys={[location.pathname]} items={menuItems} onClick={handleMenuClick}
            {...(collapsed ? {} : { openKeys, onOpenChange: setOpenKeys })} />
        </Sider>
      )}
      <Layout className="min-w-0">
        <Header style={{ padding: 0, background: colorBgContainer, height: isMobile ? 56 : 64, lineHeight: isMobile ? '56px' : '64px' }}
          className={`flex justify-between items-center shadow-sm z-10 ${isMobile ? 'pr-2 sticky top-0' : 'pr-6'}`}>
          <div className="flex items-center">
            <Button type="text" onClick={() => (isMobile ? setMobileMenuOpen(true) : setCollapsed(!collapsed))}
              icon={isMobile ? <MenuOutlined /> : collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              className={`${isMobile ? '!w-14 !h-14' : 'w-16 h-16'} text-lg`} />
            {isMobile && <span className="font-bold text-blue-600 text-lg">GLOWSKIN ADMIN</span>}
          </div>
          <div className="flex items-center gap-1">
          <NotificationBell />
          <Dropdown menu={{ items: userMenuItems }} trigger={['click']} placement="bottomRight">
            <Space className={`cursor-pointer hover:bg-gray-50 rounded-lg transition-colors ${isMobile ? 'px-2' : 'px-4 py-2'}`}>
              <Avatar src={avatarUrl} icon={!avatarUrl && <UserOutlined />} className="bg-blue-500" />
              {!isMobile && <span className="font-medium text-gray-700">Xin chào, <span className="text-blue-600">{fullName}</span></span>}
              <DownOutlined className="text-xs text-gray-400" />
            </Space>
          </Dropdown>
          </div>
        </Header>
        <Content className={`min-h-[280px] min-w-0 ${isMobile ? 'm-2 p-3' : 'm-6 p-6'}`} style={{ background: colorBgContainer, borderRadius: borderRadiusLG }}>
          <Outlet />
        </Content>
      </Layout>

      {/* HỘP THÔNG TIN CÁ NHÂN + ĐỔI ẢNH ĐẠI DIỆN */}
      <Modal title="Thông tin cá nhân" open={isProfileModalVisible} onCancel={() => setIsProfileModalVisible(false)} footer={null}>
        <div className="flex flex-col items-center gap-3 mb-4">
          <Avatar size={96} src={avatarUrl} icon={!avatarUrl && <UserOutlined />} className="bg-blue-500" />
          <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />
          <Button loading={uploadingAvatar} onClick={() => avatarInputRef.current?.click()}>
            {avatarUrl ? 'Đổi ảnh đại diện' : 'Tải ảnh đại diện'}
          </Button>
          {['DOCTOR', 'EXPERT'].includes(role) && <span className="text-xs text-gray-500">Ảnh này hiển thị công khai trên website khách hàng.</span>}
        </div>
        <Descriptions column={1} bordered size="small">
          <Descriptions.Item label="Họ tên">{fullName}</Descriptions.Item>
          <Descriptions.Item label="Email">{email}</Descriptions.Item>
          <Descriptions.Item label="Số điện thoại">{phone}</Descriptions.Item>
          <Descriptions.Item label="Vai trò"><Tag color="blue">{role}</Tag></Descriptions.Item>
        </Descriptions>
      </Modal>

      {/* Ô CHAT WIDGET DÀNH CHO CSKH */}
      {role === 'CONSULTANT' && (
        <>
          {isChatMinimized ? (
             <div 
               className="fixed bottom-6 right-6 z-50 bg-blue-600 text-white w-14 h-14 rounded-full flex justify-center items-center cursor-pointer shadow-[0_5px_15px_rgba(0,0,0,0.3)] hover:bg-blue-700 transition-colors"
               onClick={() => setIsChatMinimized(false)}
             >
                <div className="relative">
                   <MessageOutlined className="text-2xl" />
                   {chatSessions.length > 0 && (
                      <span className="absolute -top-2 -right-2 bg-red-500 text-white text-xs w-5 h-5 rounded-full flex items-center justify-center border-2 border-white">
                         {chatSessions.length}
                      </span>
                   )}
                </div>
             </div>
          ) : (
             <div className="fixed bottom-0 right-2 left-2 md:left-auto md:right-10 md:w-[600px] bg-white shadow-[0_-5px_25px_rgba(0,0,0,0.2)] rounded-t-xl flex flex-col z-50 border border-gray-200 transition-all duration-300">
                
                <div className="bg-blue-600 text-white p-3 rounded-t-xl font-bold flex justify-between items-center select-none">
                   <div className="flex items-center gap-4">
                       <span className="cursor-pointer" onClick={() => setIsChatMinimized(true)}>Trung tâm CSKH Trực tuyến ({chatSessions.length}/5 khách)</span>
                       <Switch 
                          checkedChildren="Sẵn sàng" 
                          unCheckedChildren="Đang bận" 
                          checked={isReady} 
                          onChange={handleToggleReady}
                          className={isReady ? 'bg-green-500' : 'bg-gray-400'}
                       />
                   </div>
                   {/* ĐÃ XÓA pointer-events-none ĐỂ NÚT NÀY BẤM ĐƯỢC */}
                   <Button size="small" type="text" className="text-white hover:text-gray-200" icon={<DownOutlined />} onClick={() => setIsChatMinimized(true)} />
                </div>
                
                <div className="h-[400px] flex flex-col overflow-hidden">
                  {chatSessions.length === 0 ? (
                     <div className="flex-1 flex flex-col items-center justify-center text-gray-400 bg-gray-50">
                        <MessageOutlined className="text-4xl mb-2 text-gray-300" />
                        <p>Chưa có khách hàng nào đang yêu cầu hỗ trợ.</p>
                     </div>
                  ) : (
                    <div className="flex-1 flex overflow-hidden">
                       <div className="w-1/3 border-r bg-gray-50 overflow-y-auto">
                          {chatSessions.map(session => {
                             const cust = customers.find(c => c.id === session.customerId);
                             const custName = cust?.Profile?.full_name || 'Khách vãng lai';
                             const msgArr = session.messages || [];
                             const lastMsg = msgArr.length > 0 ? msgArr[msgArr.length - 1].text : 'Đang đợi phản hồi...';
                             const isActive = session.sessionId === activeSessionId;

                             return (
                                <div key={session.sessionId} onClick={() => setActiveSessionId(session.sessionId)} className={`p-3 border-b cursor-pointer transition-colors ${isActive ? 'bg-blue-100 border-l-4 border-l-blue-600' : 'hover:bg-blue-50'}`}>
                                   <div className="font-bold text-sm truncate text-gray-800">{custName}</div>
                                   <div className="text-xs text-gray-500 truncate">{lastMsg}</div>
                                </div>
                             );
                          })}
                       </div>
                       
                       {activeSessionId ? (() => {
                          const currentSession = chatSessions.find(s => s.sessionId === activeSessionId);
                          if (!currentSession) return <div className="w-2/3 flex items-center justify-center text-gray-400 bg-white">Đang tải dữ liệu...</div>;

                          const cust = customers.find(c => c.id === currentSession.customerId);
                          const custName = cust?.Profile?.full_name || 'Khách vãng lai';

                          return (
                            <div className="w-2/3 flex flex-col bg-white">
                               <div className="p-2 border-b bg-gray-50 flex justify-between items-center shadow-sm z-10">
                                  <span className="font-bold text-sm truncate text-blue-800" style={{maxWidth: '120px'}} title={custName}>{custName}</span>
                                  <Space>
                                    <Button size="small" type="primary" onClick={() => {
                                       navigate('/appointment-management', { state: { autoFillCustomerId: currentSession.customerId } });
                                    }}>
                                      + Tạo Lịch
                                    </Button>
                                    <AttachToRecordModal open={!!attachState} customerId={attachState?.customerId} urls={attachState?.urls} onClose={() => setAttachState(null)} />
                                    <Popconfirm title="Đóng phiên chat này?" onConfirm={() => handleCloseSession(activeSessionId)}>
                                       <Button size="small" danger>Đóng</Button>
                                    </Popconfirm>
                                  </Space>
                               </div>
                               <div className="flex-1 p-3 overflow-y-auto flex flex-col gap-3">
                                  {(currentSession.messages || []).map((msg, idx) => (
                                     <div key={idx} className={`p-2 rounded-xl text-sm max-w-[85%] shadow-sm ${msg.sender === 'CONSULTANT' ? 'self-end bg-blue-600 text-white rounded-br-sm' : 'self-start bg-gray-100 text-gray-800 rounded-bl-sm'}`}>
                                        {msg.text}
                                        <ChatFiles files={msg.attachments} onAttach={msg.sender === 'CUSTOMER' && currentSession.customerId ? (urls) => setAttachState({ customerId: currentSession.customerId, urls }) : null} />
                                     </div>
                                  ))}
                                  <div ref={messagesEndRef} />
                               </div>
                               {replyDraft?.sessionId === activeSessionId && (
                                  <div className="mx-3 mb-2 p-2 rounded-lg border border-indigo-200 bg-indigo-50 text-sm max-h-48 overflow-y-auto">
                                     <div className="flex justify-between items-center mb-1">
                                        <span className="font-semibold text-indigo-800 text-xs"><RobotOutlined /> Nháp AI (kiểm tra trước khi gửi)</span>
                                        <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => setReplyDraft(null)} />
                                     </div>
                                     {replyDraft.loading && <div className="text-xs text-gray-500"><LoadingOutlined /> Đang soạn nháp theo dữ liệu phòng khám...</div>}
                                     {replyDraft.error && <div className="text-xs text-red-600">{replyDraft.error}</div>}
                                     {replyDraft.data && (
                                        <>
                                           <div className="whitespace-pre-line">{replyDraft.data.draft}</div>
                                           {replyDraft.data.notes?.length > 0 && (
                                              <ul className="list-disc pl-4 mt-1 text-xs text-amber-700">{replyDraft.data.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                                           )}
                                           {replyDraft.data.sources?.length > 0 && (
                                              <div className="text-xs text-gray-500 mt-1">Nguồn: {replyDraft.data.sources.map((x) => x.title).join('; ')}</div>
                                           )}
                                           <Button size="small" type="primary" ghost className="mt-1" onClick={() => setChatInput(replyDraft.data.draft)}>Dùng bản nháp</Button>
                                        </>
                                     )}
                                  </div>
                               )}
                               <div className="p-3 border-t bg-gray-50 flex gap-2">
                                  <Button shape="circle" title="Gợi ý trả lời bằng AI (theo giá, chính sách, sản phẩm của phòng khám)" icon={<RobotOutlined />}
                                     loading={replyDraft?.sessionId === activeSessionId && replyDraft?.loading}
                                     disabled={!(currentSession.messages || []).some(m => m.sender === 'CUSTOMER' && m.text)} onClick={handleSuggestReply} />
                                  <input ref={chatFileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden" onChange={handleSendFiles} />
                                  <Button shape="circle" title="Gửi ảnh (tối đa 5MB) hoặc PDF (tối đa 10MB)" icon={chatUploading ? <LoadingOutlined /> : <PaperClipOutlined />} disabled={chatUploading} onClick={() => chatFileRef.current?.click()} />
                                  <Input 
                                     placeholder="Nhập câu trả lời..." 
                                     value={chatInput}
                                     onChange={e => setChatInput(e.target.value)}
                                     onPressEnter={handleSendReply}
                                     className="rounded-full"
                                  />
                                  <Button type="primary" shape="circle" icon={<SendOutlined />} onClick={handleSendReply} />
                               </div>
                            </div>
                          );
                       })() : (
                          <div className="w-2/3 flex items-center justify-center text-gray-400 bg-white">
                             Chọn một phiên chat để bắt đầu
                          </div>
                       )}
                    </div>
                  )}
                </div>
             </div>
          )}
        </>
      )}
      {/* Ô chat hỏi quy trình (sổ tay) cho mọi nhân viên; CSKH đặt góc trái vì góc phải là Trung tâm CSKH */}
      <HandbookChat role={role} side={role === 'CONSULTANT' ? 'left' : 'right'} />
    </Layout>
  );
}