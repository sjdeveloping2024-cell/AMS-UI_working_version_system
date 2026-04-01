/**
 * A.M.S-UI — Frontend Script v2
 * QR gate for admins + Admin Panel (rooms, students, admins, exports, broadcast)
 */
(function () {
  "use strict";

  const STUDENT_ID_RE = /^\d{2}-\d{4}-\d{6}$/;
  const MAX_CAPACITY  = 50;
  const PAGE_SIZE     = 30;

  // ─── State ──────────────────────────────────────────────────
  let currentUser   = null;   // { role, ...fields }
  let currentRoom   = null;
  let socket        = null;
  let timerInterval = null;
  let timerLockAt   = null;
  let studentsPage  = 0;
  let studentsData  = [];
  let allRooms      = [];
  let qrCountdownInterval = null;
  let qrExpiresAt   = null;

  // editing state for room form
  let editingRoomId = null;

  // ─── DOM refs ───────────────────────────────────────────────
  const $ = id => document.getElementById(id);

  const authSection       = $('authSection');
  const dashSection       = $('dashSection');
  const loginCard         = $('loginCard');
  const registerCard      = $('registerCard');
  const loginForm         = $('loginForm');
  const loginId           = $('loginId');
  const loginMsg          = $('loginMsg');
  const registerForm      = $('registerForm');
  const regMsg            = $('regMsg');
  const toRegisterBtn     = $('toRegister');
  const cancelRegister    = $('cancelRegister');

  // QR gate
  const qrGate        = $('qrGate');
  const qrCodeImg     = $('qrCodeImg');
  const qrTokenInput  = $('qrTokenInput');
  const qrVerifyBtn   = $('qrVerifyBtn');
  const qrLogoutBtn   = $('qrLogoutBtn');
  const qrMsg         = $('qrMsg');
  const qrCountdown   = $('qrCountdown');

  const navAvatar         = $('navAvatar');
  const navName           = $('navName');
  const navId             = $('navId');
  const adminPanelBtn     = $('adminPanelBtn');
  const settingsBtn       = $('settingsBtn');
  const logoutBtn         = $('logoutBtn');
  const roomSearch        = $('roomSearch');
  const roomsList         = $('roomsList');
  const roomCount         = $('roomCount');

  const idleState         = $('idleState');
  const joinedRoomCard    = $('joinedRoomCard');
  const joinedRoomTitle   = $('joinedRoomTitle');
  const joinedRoomMeta    = $('joinedRoomMeta');
  const liveCount         = $('liveCount');
  const timerBanner       = $('roomTimerDisplay');
  const timerText         = $('timerText');
  const chatArea          = $('chatArea');

  const leaveRoomBtn      = $('leaveRoomBtn');
  const roomTimerBtn      = $('roomTimerBtn');
  const saveAttendanceBtn = $('saveAttendanceBtn');
  const showStudentsBtn   = $('showStudentsBtn');

  const settingsModal     = $('settingsModal');
  const settingsForm      = $('settingsForm');
  const closeSettings     = $('closeSettings');
  const cancelSettings    = $('cancelSettings');
  const settingsMsg       = $('settingsMsg');

  const confirmModal      = $('confirmModal');
  const confirmCheck      = $('confirmCheck');
  const proceedDownload   = $('proceedDownload');
  const cancelDownload    = $('cancelDownload');
  const cancelDownload2   = $('cancelDownload2');

  const studentsModal      = $('studentsModal');
  const studentsModalTitle = $('studentsModalTitle');
  const studentsModalCount = $('studentsModalCount');
  const studentsList       = $('studentsList');
  const nextPageBtn        = $('nextPageBtn');
  const closeStudents      = $('closeStudents');
  const closeStudents2     = $('closeStudents2');

  const timerModal   = $('timerModal');
  const timerMinutes = $('timerMinutes');
  const confirmTimer = $('confirmTimer');
  const cancelTimer  = $('cancelTimer');
  const closeTimer   = $('closeTimer');

  const adminPanelModal  = $('adminPanelModal');
  const closeAdminPanel  = $('closeAdminPanel');

  const toast = $('toast');

  // ─── Utilities ──────────────────────────────────────────────
  function validId(id)   { return STUDENT_ID_RE.test((id || '').trim()); }
  function normalize(id) { return (id || '').replace(/\s+/g, '').trim(); }

  function initials(name) {
    if (!name) return 'S';
    const p = name.trim().split(/\s+/);
    return (p[0]?.charAt(0) || 'S') + (p[1]?.charAt(0) || '');
  }

  function showToast(msg, type = 'info') {
    toast.textContent = msg;
    toast.className   = `toast show toast-${type}`;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toast.className = 'toast'; }, 4000);
  }

  function setMsg(el, text, isError = false) {
    if (!el) return;
    el.textContent = text;
    el.className   = 'field-msg ' + (text ? (isError ? 'error' : 'success') : '');
  }

  async function apiFetch(path, opts = {}) {
    const res  = await fetch(path, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  const isAdmin = () => currentUser && currentUser.role === 'admin';

  // ─── QR Countdown ───────────────────────────────────────────
  function startQRCountdown(expiresAt) {
    qrExpiresAt = new Date(expiresAt);
    clearInterval(qrCountdownInterval);
    qrCountdownInterval = setInterval(() => {
      const rem = qrExpiresAt.getTime() - Date.now();
      if (rem <= 0) {
        clearInterval(qrCountdownInterval);
        qrCountdown.textContent = '0:00';
        setMsg(qrMsg, 'QR code expired — please log in again.', true);
        qrVerifyBtn.disabled = true;
        return;
      }
      const m = Math.floor(rem / 60000);
      const s = Math.floor((rem % 60000) / 1000);
      qrCountdown.textContent = `${m}:${String(s).padStart(2, '0')}`;
    }, 1000);
  }

  function showQRGate(qrB64, expiresAt) {
    qrCodeImg.src = `data:image/png;base64,${qrB64}`;
    setMsg(qrMsg, '');
    qrTokenInput.value   = '';
    qrVerifyBtn.disabled = false;
    qrGate.classList.remove('hidden');
    startQRCountdown(expiresAt);
  }

  function hideQRGate() {
    clearInterval(qrCountdownInterval);
    qrGate.classList.add('hidden');
  }

  // ─── QR Verify ──────────────────────────────────────────────
  qrVerifyBtn.addEventListener('click', async () => {
    const token = qrTokenInput.value.trim();
    if (!token) { setMsg(qrMsg, 'Please enter the password from the QR code.', true); return; }
    try {
      const data = await apiFetch('/api/admin/verify-qr', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      currentUser = { role: 'admin', ...data.admin, qr_verified: true };
      hideQRGate();
      finishDashboard();
      showToast(`Welcome, ${currentUser.full_name}!`, 'success');
    } catch (err) {
      setMsg(qrMsg, err.message, true);
    }
  });

  qrLogoutBtn.addEventListener('click', async () => {
    try { await apiFetch('/api/logout', { method: 'POST' }); } catch (_) {}
    resetToAuth();
  });

  // ─── Socket ─────────────────────────────────────────────────
  function connectSocket() {
    if (socket) socket.disconnect();
    socket = io({ withCredentials: true });

    socket.on('connect', () => {
      if (currentRoom) socket.emit('join_room', { room_id: currentRoom.id });
    });

    socket.on('student_joined', ({ room_id, full_name, student_count }) => {
      if (currentRoom?.id === room_id) {
        liveCount.textContent = student_count;
        addNotification(`${full_name} joined the room.`);
      }
    });

    socket.on('student_left', ({ room_id, full_name, student_count }) => {
      if (currentRoom?.id === room_id) {
        liveCount.textContent = student_count;
        addNotification(`${full_name} left the room.`);
      }
    });

    socket.on('room_joined', ({ student_count, lock }) => {
      liveCount.textContent = student_count;
      if (lock) applyLock(lock);
    });

    socket.on('room_left', () => clearTimerUI());

    socket.on('room_timer_set', ({ room_id, lock_at, minutes }) => {
      if (currentRoom?.id === room_id) {
        timerLockAt = new Date(lock_at);
        startTimerUI();
        addNotification(`Room timer set — locks in ${minutes} minute(s).`);
      }
    });

    socket.on('room_timer_cleared', ({ room_id }) => {
      if (currentRoom?.id === room_id) {
        clearTimerUI();
        addNotification('Room timer cleared.');
      }
    });

    socket.on('room_locked', ({ room_id }) => {
      if (currentRoom?.id === room_id) {
        timerBanner.classList.add('locked');
        timerText.textContent = 'Room is locked — no new students can join.';
        showToast('This room is now locked.', 'error');
        roomTimerBtn.classList.add('hidden');
      }
    });

    socket.on('broadcast_message', ({ from, message }) => {
      addNotification(`📢 ${from}: ${message}`);
      showToast(`📢 ${from}: ${message}`, 'info');
    });

    socket.on('kicked', () => {
      showToast('You have been removed from this room by an admin.', 'error');
      currentRoom = null;
      clearTimerUI();
      joinedRoomCard.classList.add('hidden');
      idleState.classList.remove('hidden');
      renderRooms();
    });

    socket.on('error', ({ message }) => showToast(message, 'error'));
  }

  function disconnectSocket() {
    if (socket) { socket.disconnect(); socket = null; }
  }

  // ─── Timer UI ───────────────────────────────────────────────
  function startTimerUI() {
    timerBanner.classList.remove('hidden', 'locked');
    clearInterval(timerInterval);
    timerInterval = setInterval(tickTimer, 1000);
    tickTimer();
  }

  function tickTimer() {
    if (!timerLockAt) return;
    const rem = timerLockAt.getTime() - Date.now();
    if (rem <= 0) {
      timerText.textContent = 'Room is locked — timer ended.';
      timerBanner.classList.add('locked');
      clearInterval(timerInterval);
      return;
    }
    const m = Math.floor(rem / 60000);
    const s = Math.floor((rem % 60000) / 1000);
    timerText.textContent = `Room locks in ${m}m ${String(s).padStart(2, '0')}s`;
  }

  function clearTimerUI() {
    clearInterval(timerInterval);
    timerLockAt = null;
    timerBanner.classList.add('hidden');
    timerBanner.classList.remove('locked');
    timerText.textContent = '';
  }

  function applyLock(lock) {
    if (!lock) return;
    timerLockAt = new Date(lock.lock_at);
    if (lock.locked) {
      timerBanner.classList.remove('hidden');
      timerBanner.classList.add('locked');
      timerText.textContent = 'Room is locked — no new students can join.';
    } else {
      startTimerUI();
    }
  }

  // ─── Notifications ──────────────────────────────────────────
  function addNotification(msg) {
    if (!chatArea) return;
    if (chatArea.querySelector('.notify-placeholder')) chatArea.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'notify-entry';
    p.textContent = msg;
    chatArea.appendChild(p);
    chatArea.scrollTop = chatArea.scrollHeight;
    setTimeout(() => p.remove(), 8000);
  }

  // ─── Profile ────────────────────────────────────────────────
  function renderProfile() {
    if (!currentUser) return;
    const name = currentUser.full_name;
    const uid  = currentUser.admin_id || currentUser.student_id;
    navAvatar.textContent = initials(name);
    navName.textContent   = name;
    navId.textContent     = uid;
  }

  function updateAdminUI() {
    const admin = isAdmin();
    roomTimerBtn.classList.toggle('hidden', !admin);
    saveAttendanceBtn.classList.toggle('hidden', !admin);
    adminPanelBtn.classList.toggle('hidden', !admin);
  }

  // ─── Dashboard ──────────────────────────────────────────────
  async function showDashboard() {
    authSection.classList.add('hidden');
    dashSection.classList.remove('hidden');

    if (isAdmin() && !currentUser.qr_verified) {
      // Admin hasn't passed QR gate yet — handled by login response
      return;
    }
    finishDashboard();
  }

  function finishDashboard() {
    renderProfile();
    updateAdminUI();
    connectSocket();
    loadRooms();
    idleState.classList.remove('hidden');
    joinedRoomCard.classList.add('hidden');
    chatArea.innerHTML = '<span class="notify-placeholder" style="color:var(--text-muted);font-size:13px">Activity will appear here…</span>';
  }

  // ─── Load rooms ─────────────────────────────────────────────
  async function loadRooms() {
    try {
      allRooms = await apiFetch('/api/rooms');
      renderRooms();
    } catch {
      showToast('Failed to load rooms.', 'error');
    }
  }

  function renderRooms() {
    const q        = (roomSearch.value || '').toLowerCase().trim();
    const filtered = q
      ? allRooms.filter(r => r.title.toLowerCase().includes(q) || r.meta.toLowerCase().includes(q))
      : allRooms;

    roomsList.innerHTML   = '';
    roomCount.textContent = filtered.length;

    if (!filtered.length) {
      roomsList.innerHTML = `<div class="room-not-found">No rooms found for "${q}"</div>`;
      return;
    }

    filtered.forEach(room => {
      const isLocked = room.lock && room.lock.locked;
      const isActive = currentRoom?.id === room.id;
      const div = document.createElement('div');
      div.className = 'room-item' + (isLocked ? ' locked' : '') + (isActive ? ' active' : '');
      div.innerHTML = `
        <div class="room-icon">
          ${isLocked
            ? `<svg viewBox="0 0 20 20" fill="none"><rect x="5" y="9" width="10" height="8" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 9V7a3 3 0 016 0v2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`
            : `<svg viewBox="0 0 20 20" fill="none"><rect x="3" y="8" width="14" height="9" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8V7a3 3 0 016 0v1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`}
        </div>
        <div class="room-info">
          <div class="room-title">${room.title}</div>
          <div class="room-meta">${room.meta}</div>
        </div>
        <div class="room-count">${room.student_count}</div>
      `;
      if (!isLocked || isAdmin()) {
        div.style.cursor = 'pointer';
        div.addEventListener('click', () => joinRoom(room));
      }
      roomsList.appendChild(div);
    });
  }

  // ─── Join / Leave Room ──────────────────────────────────────
  function joinRoom(room) {
    currentRoom = room;
    idleState.classList.add('hidden');
    joinedRoomCard.classList.remove('hidden');
    joinedRoomTitle.textContent = room.title;
    joinedRoomMeta.textContent  = room.meta;
    liveCount.textContent       = room.student_count || 0;
    clearTimerUI();
    chatArea.innerHTML = '<span class="notify-placeholder" style="color:var(--text-muted);font-size:13px">Activity will appear here…</span>';
    if (room.lock) applyLock(room.lock);
    updateAdminUI();
    renderRooms();
    socket.emit('join_room', { room_id: room.id });
    joinedRoomCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  leaveRoomBtn.addEventListener('click', () => {
    if (!currentRoom) return;
    socket.emit('leave_room', { room_id: currentRoom.id });
    currentRoom = null;
    clearTimerUI();
    joinedRoomCard.classList.add('hidden');
    idleState.classList.remove('hidden');
    renderRooms();
  });

  roomSearch.addEventListener('input', renderRooms);

  // ─── Login ──────────────────────────────────────────────────
  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    const sid = normalize(loginId.value);
    if (!validId(sid)) { setMsg(loginMsg, 'Invalid format — use 00-0000-000000', true); return; }

    try {
      const data = await apiFetch('/api/login', {
        method: 'POST',
        body: JSON.stringify({ student_id: sid }),
      });

      authSection.classList.add('hidden');
      dashSection.classList.remove('hidden');

      if (data.role === 'admin') {
        currentUser = { role: 'admin', ...data.admin, qr_verified: false };
        showQRGate(data.qr_b64, data.expires_at);
      } else {
        currentUser = { role: 'student', ...data.student };
        finishDashboard();
      }
    } catch (err) {
      setMsg(loginMsg, err.message, true);
    }
  });

  loginId.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); loginForm.dispatchEvent(new Event('submit')); }
  });

  // ─── Register ───────────────────────────────────────────────
  toRegisterBtn.addEventListener('click', () => {
    loginCard.classList.add('hidden-card');
    registerCard.classList.remove('hidden-card');
    registerCard.style.display = '';
  });

  cancelRegister.addEventListener('click', () => {
    registerCard.classList.add('hidden-card');
    loginCard.classList.remove('hidden-card');
    setTimeout(() => { registerCard.style.display = 'none'; }, 300);
  });

  registerForm.addEventListener('submit', async e => {
    e.preventDefault();
    const full_name  = $('fullName').value.trim();
    const student_id = normalize($('regStudentId').value);
    const section    = $('section').value.trim();
    const course     = $('course').value.trim();
    if (!validId(student_id)) { setMsg(regMsg, 'Invalid student ID format', true); return; }
    try {
      await apiFetch('/api/register', {
        method: 'POST', body: JSON.stringify({ full_name, student_id, section, course }),
      });
      setMsg(regMsg, 'Registered successfully! Returning to login…', false);
      setTimeout(() => {
        registerForm.reset();
        loginId.value = student_id;
        cancelRegister.click();
        setMsg(regMsg, '');
      }, 1500);
    } catch (err) {
      setMsg(regMsg, err.message, true);
    }
  });

  // ─── Logout ─────────────────────────────────────────────────
  logoutBtn.addEventListener('click', async () => {
    try { await apiFetch('/api/logout', { method: 'POST' }); } catch (_) {}
    resetToAuth();
  });

  function resetToAuth() {
    currentUser = null;
    currentRoom = null;
    clearTimerUI();
    hideQRGate();
    disconnectSocket();
    dashSection.classList.add('hidden');
    authSection.classList.remove('hidden');
    loginId.value = '';
    setMsg(loginMsg, '');
  }

  // ─── Settings ───────────────────────────────────────────────
  settingsBtn.addEventListener('click', () => {
    if (!currentUser) return;
    const uid = currentUser.student_id || currentUser.admin_id;
    $('set_fullName').value  = currentUser.full_name;
    $('set_studentId').value = uid;
    $('set_section').value   = currentUser.section || '';
    $('set_course').value    = currentUser.course || currentUser.department || '';
    setMsg(settingsMsg, '');
    settingsModal.classList.remove('hidden');
  });

  [closeSettings, cancelSettings].forEach(b => b?.addEventListener('click', () => settingsModal.classList.add('hidden')));
  settingsModal.addEventListener('click', e => { if (e.target === settingsModal) settingsModal.classList.add('hidden'); });

  settingsForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (isAdmin()) { setMsg(settingsMsg, 'Admin profiles are managed by the system.', true); return; }
    const full_name  = $('set_fullName').value.trim();
    const student_id = normalize($('set_studentId').value);
    const section    = $('set_section').value.trim();
    const course     = $('set_course').value.trim();
    if (!validId(student_id)) { setMsg(settingsMsg, 'Invalid student ID format', true); return; }
    try {
      const data = await apiFetch(`/api/student/${currentUser.student_id}`, {
        method: 'PUT', body: JSON.stringify({ full_name, student_id, section, course }),
      });
      currentUser = { role: 'student', ...data };
      renderProfile();
      setMsg(settingsMsg, 'Saved!', false);
      setTimeout(() => settingsModal.classList.add('hidden'), 1200);
    } catch (err) {
      setMsg(settingsMsg, err.message, true);
    }
  });

  // ─── Timer modal ────────────────────────────────────────────
  roomTimerBtn.addEventListener('click', () => { timerMinutes.value = 10; timerModal.classList.remove('hidden'); });
  [cancelTimer, closeTimer].forEach(b => b?.addEventListener('click', () => timerModal.classList.add('hidden')));
  timerModal.addEventListener('click', e => { if (e.target === timerModal) timerModal.classList.add('hidden'); });

  confirmTimer.addEventListener('click', async () => {
    if (!currentRoom) return;
    const mins = parseInt(timerMinutes.value, 10);
    if (isNaN(mins) || mins < 1 || mins > 30) { showToast('Enter 1–30.', 'error'); return; }
    try {
      await apiFetch(`/api/room/${currentRoom.id}/timer`, {
        method: 'POST', body: JSON.stringify({ minutes: mins }),
      });
      timerModal.classList.add('hidden');
      showToast(`Timer set — locks in ${mins} min.`, 'success');
    } catch (err) { showToast(err.message, 'error'); }
  });

  // ─── Students modal ─────────────────────────────────────────
  showStudentsBtn.addEventListener('click', async () => {
    if (!currentRoom) return;
    try {
      const data = await apiFetch(`/api/room/${currentRoom.id}/students`);
      studentsData = data.students;
      studentsPage = 0;
      studentsModalTitle.textContent = `Students in ${currentRoom.title}`;
      renderStudentsPage();
      studentsModal.classList.remove('hidden');
    } catch { showToast('Could not load students.', 'error'); }
  });

  function renderStudentsPage() {
    const start = studentsPage * PAGE_SIZE;
    const page  = studentsData.slice(start, start + PAGE_SIZE);
    studentsModalCount.textContent = `${studentsData.length} / ${MAX_CAPACITY} students`;
    studentsList.innerHTML = '';
    if (!page.length) {
      studentsList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;padding:16px 0">No students in this room.</p>';
      nextPageBtn.style.display = 'none';
      return;
    }
    page.forEach((s, i) => {
      const row = document.createElement('div');
      row.className = 'student-row';
      row.innerHTML = `
        <span class="student-num">${start + i + 1}</span>
        <div class="student-avatar">${initials(s.full_name)}</div>
        <div class="student-info">
          <div class="student-name">${s.full_name}</div>
          <div class="student-detail">${s.student_id} · ${s.section} / ${s.course}</div>
        </div>
        ${isAdmin() ? `<button class="btn btn-ghost btn-sm kick-btn" data-id="${s.student_id}">Kick</button>` : ''}
      `;
      studentsList.appendChild(row);
    });
    // Kick buttons
    studentsList.querySelectorAll('.kick-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.id;
        if (!confirm(`Remove ${sid} from this room?`)) return;
        try {
          await apiFetch(`/api/admin/kick/${currentRoom.id}/${sid}`, { method: 'POST' });
          showToast('Student removed.', 'success');
          const d = await apiFetch(`/api/room/${currentRoom.id}/students`);
          studentsData = d.students;
          renderStudentsPage();
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
    nextPageBtn.style.display = (start + PAGE_SIZE) < studentsData.length ? '' : 'none';
  }

  nextPageBtn.addEventListener('click', () => { studentsPage++; renderStudentsPage(); });
  [closeStudents, closeStudents2].forEach(b => b?.addEventListener('click', () => studentsModal.classList.add('hidden')));
  studentsModal.addEventListener('click', e => { if (e.target === studentsModal) studentsModal.classList.add('hidden'); });

  // ─── Save Attendance (PDF) ──────────────────────────────────
  saveAttendanceBtn.addEventListener('click', () => {
    if (!currentRoom) { showToast('Join a room first.', 'error'); return; }
    confirmCheck.checked = false;
    proceedDownload.disabled = true;
    confirmModal.classList.remove('hidden');
  });

  confirmCheck.addEventListener('change', () => { proceedDownload.disabled = !confirmCheck.checked; });
  [cancelDownload, cancelDownload2].forEach(b => b?.addEventListener('click', () => confirmModal.classList.add('hidden')));
  confirmModal.addEventListener('click', e => { if (e.target === confirmModal) confirmModal.classList.add('hidden'); });

  proceedDownload.addEventListener('click', async () => {
    if (!currentRoom) return;
    let students = [];
    try {
      const d = await apiFetch(`/api/room/${currentRoom.id}/students`);
      students = d.students;
    } catch { showToast('Failed to fetch student list.', 'error'); return; }
    if (!students.length) { showToast('No students in this room.', 'error'); confirmModal.classList.add('hidden'); return; }

    students.sort((a, b) => {
      const ln = n => (n.full_name || '').trim().split(/\s+/).pop().toLowerCase();
      return ln(a).localeCompare(ln(b));
    });

    try {
      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({ unit: 'pt', format: 'letter' });
      const margin = 40; let y = margin; const lh = 16;
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      let h = now.getHours(); const min = String(now.getMinutes()).padStart(2, '0');
      const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;

      doc.setFontSize(14); doc.text('Attendance List', margin, y); y += 20;
      doc.setFontSize(11);
      doc.text(`Room: ${currentRoom.title} — ${currentRoom.meta}`, margin, y); y += lh;
      doc.text('Generated by A.M.S-UI', margin, y); y += lh;
      doc.text(`Date: ${dateStr}`, margin, y); y += lh;
      doc.text(`Downloaded: ${h}:${min} ${ap}`, margin, y); y += 22;
      doc.setFontSize(10);
      doc.text('No.', margin, y); doc.text('Student ID', margin+50, y);
      doc.text('Full Name', margin+190, y); doc.text('Section / Course', margin+420, y);
      y += 6; doc.setLineWidth(0.5); doc.line(margin, y, 550, y); y += 12;
      students.forEach((s, idx) => {
        if (y > 740) { doc.addPage(); y = margin; }
        doc.text(String(idx+1), margin, y);
        doc.text(s.student_id, margin+50, y);
        doc.text(s.full_name || '-', margin+190, y, { maxWidth: 220 });
        doc.text(`${s.section} / ${s.course}`, margin+420, y);
        y += lh;
      });
      const filename = `${currentRoom.id}_attendance_${dateStr}.pdf`;
      doc.save(filename);
      await apiFetch(`/api/room/${currentRoom.id}/export`, {
        method: 'POST', body: JSON.stringify({ student_count: students.length }),
      }).catch(() => {});
      confirmModal.classList.add('hidden');
      showToast(`PDF saved: ${filename}`, 'success');
    } catch (err) { console.error(err); showToast('Failed to create PDF.', 'error'); }
  });

  // ═══════════════════════════════════════════════════════════
  //  ADMIN PANEL
  // ═══════════════════════════════════════════════════════════

  adminPanelBtn.addEventListener('click', () => {
    adminPanelModal.classList.remove('hidden');
    loadAdminTab('rooms');
  });
  closeAdminPanel.addEventListener('click', () => adminPanelModal.classList.add('hidden'));
  adminPanelModal.addEventListener('click', e => { if (e.target === adminPanelModal) adminPanelModal.classList.add('hidden'); });

  // Tab switching
  document.querySelectorAll('.admin-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.admin-tab-content').forEach(c => c.classList.add('hidden'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      $(`tab-${tab}`).classList.remove('hidden');
      loadAdminTab(tab);
    });
  });

  function loadAdminTab(tab) {
    if (tab === 'rooms')     loadAdminRooms();
    if (tab === 'students')  loadAdminStudents();
    if (tab === 'admins')    loadAdminAdmins();
    if (tab === 'exports')   loadAdminExports();
    if (tab === 'broadcast') loadBroadcastRooms();
  }

  // ── Rooms tab ──────────────────────────────────────────────
  async function loadAdminRooms() {
    const list = $('adminRoomsList');
    list.innerHTML = '<p class="admin-loading">Loading…</p>';
    try {
      const rooms = await apiFetch('/api/rooms');
      list.innerHTML = '';
      rooms.forEach(r => {
        const row = document.createElement('div');
        row.className = 'admin-row';
        row.innerHTML = `
          <div class="admin-row-info">
            <span class="admin-row-title">${r.title}</span>
            <span class="admin-row-sub">${r.id} · ${r.meta} · ${r.student_count} students</span>
          </div>
          <div class="admin-row-actions">
            <button class="btn btn-ghost btn-sm edit-room-btn" data-id="${r.id}" data-title="${r.title}" data-meta="${r.meta}">Edit</button>
            <button class="btn btn-danger btn-sm del-room-btn" data-id="${r.id}">Delete</button>
          </div>
        `;
        list.appendChild(row);
      });
      list.querySelectorAll('.edit-room-btn').forEach(btn => btn.addEventListener('click', () => openRoomForm(btn.dataset.id, btn.dataset.title, btn.dataset.meta)));
      list.querySelectorAll('.del-room-btn').forEach(btn => btn.addEventListener('click', () => deleteRoom(btn.dataset.id)));
    } catch { list.innerHTML = '<p class="admin-error">Failed to load rooms.</p>'; }
  }

  $('addRoomBtn').addEventListener('click', () => openRoomForm(null));
  $('roomFormCancel').addEventListener('click', () => { $('roomFormWrap').classList.add('hidden'); editingRoomId = null; });

  function openRoomForm(id, title = '', meta = '') {
    editingRoomId = id;
    $('roomFormTitle').textContent = id ? 'Edit Room' : 'Add Room';
    $('rfId').value    = id || '';
    $('rfId').disabled = !!id;
    $('rfTitle').value = title;
    $('rfMeta').value  = meta;
    setMsg($('roomFormMsg'), '');
    $('roomFormWrap').classList.remove('hidden');
    $('rfTitle').focus();
  }

  $('roomFormSave').addEventListener('click', async () => {
    const rid   = $('rfId').value.trim().toLowerCase().replace(/\s+/g, '-');
    const title = $('rfTitle').value.trim();
    const meta  = $('rfMeta').value.trim();
    if (!title || !meta || (!editingRoomId && !rid)) {
      setMsg($('roomFormMsg'), 'All fields required.', true); return;
    }
    try {
      if (editingRoomId) {
        await apiFetch(`/api/admin/rooms/${editingRoomId}`, { method: 'PUT', body: JSON.stringify({ title, meta }) });
      } else {
        await apiFetch('/api/admin/rooms', { method: 'POST', body: JSON.stringify({ id: rid, title, meta }) });
      }
      $('roomFormWrap').classList.add('hidden');
      editingRoomId = null;
      loadAdminRooms();
      loadRooms();
      showToast('Room saved.', 'success');
    } catch (err) { setMsg($('roomFormMsg'), err.message, true); }
  });

  async function deleteRoom(id) {
    if (!confirm(`Delete room "${id}"? This also removes all attendance records for it.`)) return;
    try {
      await apiFetch(`/api/admin/rooms/${id}`, { method: 'DELETE' });
      loadAdminRooms(); loadRooms();
      showToast('Room deleted.', 'success');
    } catch (err) { showToast(err.message, 'error'); }
  }

  // ── Students tab ───────────────────────────────────────────
  $('refreshStudentsBtn').addEventListener('click', loadAdminStudents);

  async function loadAdminStudents() {
    const list = $('adminStudentsList');
    list.innerHTML = '<p class="admin-loading">Loading…</p>';
    try {
      const students = await apiFetch('/api/admin/students');
      list.innerHTML = '';
      if (!students.length) { list.innerHTML = '<p class="admin-empty">No students registered yet.</p>'; return; }
      students.forEach(s => {
        const row = document.createElement('div');
        row.className = 'admin-row';
        row.innerHTML = `
          <div class="admin-row-info">
            <span class="admin-row-title">${s.full_name}</span>
            <span class="admin-row-sub">${s.student_id} · ${s.section} / ${s.course}</span>
          </div>
          <div class="admin-row-actions">
            <button class="btn btn-accent btn-sm promote-btn" data-id="${s.student_id}" data-name="${s.full_name}">Promote to Admin</button>
          </div>
        `;
        list.appendChild(row);
      });
      list.querySelectorAll('.promote-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm(`Promote ${btn.dataset.name} to admin? They will be moved out of the students list.`)) return;
          try {
            await apiFetch(`/api/admin/promote/${btn.dataset.id}`, { method: 'POST' });
            showToast('Student promoted to admin.', 'success');
            loadAdminStudents();
            loadAdminAdmins();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch { list.innerHTML = '<p class="admin-error">Failed to load students.</p>'; }
  }

  // ── Admins tab ─────────────────────────────────────────────
  async function loadAdminAdmins() {
    const list = $('adminAdminsList');
    list.innerHTML = '<p class="admin-loading">Loading…</p>';
    try {
      const admins = await apiFetch('/api/admin/students').then(() =>
        apiFetch('/api/admin/students')
      ).catch(() => []);
      // get admins via promote endpoint isn't ideal — use a dedicated fetch
      const res = await fetch('/api/admin/admins-list', { credentials: 'include' });
      const data = res.ok ? await res.json() : [];
      list.innerHTML = '';
      if (!data.length) { list.innerHTML = '<p class="admin-empty">No admins found.</p>'; return; }
      data.forEach(a => {
        const isSelf = a.admin_id === (currentUser.admin_id);
        const row = document.createElement('div');
        row.className = 'admin-row';
        row.innerHTML = `
          <div class="admin-row-info">
            <span class="admin-row-title">${a.full_name} ${isSelf ? '<span class="admin-badge">YOU</span>' : ''}</span>
            <span class="admin-row-sub">${a.admin_id} · ${a.department}</span>
          </div>
          <div class="admin-row-actions">
            ${!isSelf ? `<button class="btn btn-ghost btn-sm demote-btn" data-id="${a.admin_id}" data-name="${a.full_name}">Demote</button>` : ''}
          </div>
        `;
        list.appendChild(row);
      });
      list.querySelectorAll('.demote-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm(`Demote ${btn.dataset.name} back to student?`)) return;
          try {
            await apiFetch(`/api/admin/demote/${btn.dataset.id}`, { method: 'POST' });
            showToast('Admin demoted to student.', 'success');
            loadAdminAdmins();
            loadAdminStudents();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch { list.innerHTML = '<p class="admin-error">Failed to load admins.</p>'; }
  }

  // ── Exports tab ────────────────────────────────────────────
  $('refreshExportsBtn').addEventListener('click', loadAdminExports);

  async function loadAdminExports() {
    const list = $('adminExportsList');
    list.innerHTML = '<p class="admin-loading">Loading…</p>';
    try {
      const rows = await apiFetch('/api/admin/exports');
      list.innerHTML = '';
      if (!rows.length) { list.innerHTML = '<p class="admin-empty">No exports yet.</p>'; return; }
      rows.forEach(r => {
        const row = document.createElement('div');
        row.className = 'admin-row';
        row.innerHTML = `
          <div class="admin-row-info">
            <span class="admin-row-title">${r.room_title} <span style="opacity:.5;font-size:12px">${r.room_id}</span></span>
            <span class="admin-row-sub">By ${r.admin_name} · ${r.student_count} students · ${new Date(r.exported_at).toLocaleString()}</span>
          </div>
        `;
        list.appendChild(row);
      });
    } catch { list.innerHTML = '<p class="admin-error">Failed to load exports.</p>'; }
  }

  // ── Broadcast tab ──────────────────────────────────────────
  // ── Custom dropdown for broadcast room ─────────────────────
  (function initBroadcastDropdown() {
    const wrap     = $('broadcastRoomWrap');
    const btn      = $('broadcastRoomBtn');
    const label    = $('broadcastRoomLabel');
    const dropdown = $('broadcastRoomDropdown');
    const hidden   = $('broadcastRoom');

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = !dropdown.classList.contains('hidden');
      dropdown.classList.toggle('hidden', isOpen);
      wrap.classList.toggle('open', !isOpen);
    });

    document.addEventListener('click', () => {
      dropdown.classList.add('hidden');
      wrap.classList.remove('open');
    });

    dropdown.addEventListener('click', e => {
      const opt = e.target.closest('.custom-select-option');
      if (!opt) return;
      hidden.value = opt.dataset.value;
      label.textContent = opt.textContent;
      dropdown.querySelectorAll('.custom-select-option').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
      dropdown.classList.add('hidden');
      wrap.classList.remove('open');
    });
  })();

  async function loadBroadcastRooms() {
    const dropdown = $('broadcastRoomDropdown');
    const hidden   = $('broadcastRoom');
    const label    = $('broadcastRoomLabel');

    // Reset to default
    dropdown.innerHTML = '<div class="custom-select-option selected" data-value="">— All Rooms —</div>';
    hidden.value = '';
    label.textContent = '— All Rooms —';

    try {
      const rooms = await apiFetch('/api/rooms');
      rooms.forEach(r => {
        const div = document.createElement('div');
        div.className = 'custom-select-option';
        div.dataset.value = r.id;
        div.textContent = `${r.title} (${r.student_count} students)`;
        dropdown.appendChild(div);
      });
    } catch {}
  }

  $('sendBroadcastBtn').addEventListener('click', async () => {
    const room_id = $('broadcastRoom').value;
    const message = $('broadcastMsg').value.trim();
    if (!message) { setMsg($('broadcastStatus'), 'Message cannot be empty.', true); return; }
    try {
      await apiFetch('/api/admin/broadcast', {
        method: 'POST', body: JSON.stringify({ room_id, message }),
      });
      $('broadcastMsg').value = '';
      setMsg($('broadcastStatus'), 'Message sent!', false);
      setTimeout(() => setMsg($('broadcastStatus'), ''), 3000);
    } catch (err) { setMsg($('broadcastStatus'), err.message, true); }
  });

  // ─── Session restore ────────────────────────────────────────
  (async function init() {
    try {
      const data = await apiFetch('/api/me');
      if (data.role === 'admin') {
        currentUser = { role: 'admin', ...data };
        authSection.classList.add('hidden');
        dashSection.classList.remove('hidden');
        if (!data.qr_verified) {
          // Need to re-login to get a fresh QR
          resetToAuth();
          setMsg(loginMsg, 'Admin session expired — please log in again.', true);
        } else {
          finishDashboard();
        }
      } else {
        currentUser = { role: 'student', ...data };
        authSection.classList.add('hidden');
        dashSection.classList.remove('hidden');
        finishDashboard();
      }
    } catch (_) {
      authSection.classList.remove('hidden');
      dashSection.classList.add('hidden');
    }
  })();

})();