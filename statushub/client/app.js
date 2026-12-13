const api = {
  token: localStorage.getItem('statushub_token') || '',
  async request(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message || 'Request failed');
    return data;
  }
};

const els = {
  auth: document.getElementById('auth-panel'),
  dash: document.getElementById('dash'),
  detail: document.getElementById('detail'),
  userbar: document.getElementById('userbar'),
  sessions: document.getElementById('sessions'),
  sub: document.getElementById('sub-view'),
  authError: document.getElementById('auth-error'),
  detailStatus: document.getElementById('detail-status'),
  detailError: document.getElementById('detail-error'),
  qrBox: document.getElementById('qr-box'),
  pairCode: document.getElementById('pair-code')
};

let currentSession = null;
let pollTimer = null;
let eventSource = null;

function show(view) {
  els.auth.classList.toggle('hidden', view !== 'auth');
  els.dash.classList.toggle('hidden', view !== 'dash');
  els.detail.classList.toggle('hidden', view !== 'detail');
}

async function boot() {
  if (!api.token) return show('auth');
  try {
    await loadMe();
    await loadSessions();
    show('dash');
  } catch {
    api.token = '';
    localStorage.removeItem('statushub_token');
    show('auth');
  }
}

async function loadMe() {
  const data = await api.request('/api/me');
  els.userbar.classList.remove('hidden');
  els.userbar.innerHTML = `<span>${data.user.email}</span> <button class="ghost" id="logout">Log out</button>`;
  document.getElementById('logout').onclick = () => {
    api.token = '';
    localStorage.removeItem('statushub_token');
    location.reload();
  };
  const sub = data.subscription;
  els.sub.innerHTML = `<p class="pill">${sub.plan} · ${sub.status}</p><p class="muted">Up to ${sub.maxSessions} WhatsApp connection(s)</p>`;
}

async function loadSessions() {
  const data = await api.request('/api/whatsapp/sessions');
  if (!data.sessions.length) {
    els.sessions.innerHTML = '<p class="muted">No WhatsApp accounts connected yet.</p>';
    return;
  }
  els.sessions.innerHTML = data.sessions.map((s) => `
    <article class="session" data-id="${s.id}">
      <strong>${s.phoneNumber || 'Not paired'}</strong>
      <div class="pill">${s.status}</div>
      <p class="muted">${s.lastError || s.lastConnectedAt || ''}</p>
    </article>
  `).join('');
  els.sessions.querySelectorAll('.session').forEach((el) => {
    el.onclick = () => openSession(el.dataset.id);
  });
}

async function openSession(id) {
  currentSession = id;
  show('detail');
  listen(id);
  await refreshDetail();
}

async function refreshDetail() {
  if (!currentSession) return;
  try {
    const status = await api.request(`/api/whatsapp/status?sessionId=${currentSession}`);
    const s = status.session;
    els.detailStatus.innerHTML = `
      <p class="pill">${s.status}</p>
      <p>Phone: ${s.phoneNumber || '—'}</p>
      <p class="muted">Last connected: ${s.lastConnectedAt || 'never'}</p>
      <p class="muted">Health: ${s.health ? JSON.stringify(s.health) : 'n/a'}</p>
    `;
    if (['WAITING_FOR_PAIRING', 'CONNECTING'].includes(s.status)) {
      const qr = await api.request(`/api/whatsapp/qr?sessionId=${currentSession}`);
      if (qr.qr) {
        els.qrBox.classList.remove('hidden');
        els.qrBox.innerHTML = `<img alt="WhatsApp QR" src="${qr.qr}" /><p class="muted">Expires ${qr.expiresAt || ''}</p>`;
      }
    } else {
      els.qrBox.classList.add('hidden');
    }
  } catch (err) {
    els.detailError.textContent = err.message;
  }
}

function listen(sessionId) {
  eventSource?.close();
  pollTimer && clearInterval(pollTimer);
  const headers = { Authorization: `Bearer ${api.token}` };
  fetch(`/api/whatsapp/events?sessionId=${sessionId}`, { headers }).then(async (res) => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const chunks = buf.split('\n\n');
      buf = chunks.pop();
      for (const chunk of chunks) {
        const line = chunk.replace(/^data: /, '');
        if (line) refreshDetail();
      }
    }
  }).catch(() => {
    pollTimer = setInterval(refreshDetail, 3000);
  });
}

document.getElementById('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const data = await api.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: form.get('email'), password: form.get('password') })
    });
    api.token = data.token;
    localStorage.setItem('statushub_token', data.token);
    await boot();
  } catch (err) {
    els.authError.textContent = err.message;
  }
};

document.getElementById('register-btn').onclick = async () => {
  const form = document.getElementById('auth-form');
  const data = new FormData(form);
  try {
    const result = await api.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: data.get('email'), password: data.get('password') })
    });
    api.token = result.token;
    localStorage.setItem('statushub_token', result.token);
    await boot();
  } catch (err) {
    els.authError.textContent = err.message;
  }
};

document.getElementById('new-session').onclick = async () => {
  const data = await api.request('/api/whatsapp/connect', { method: 'POST', body: '{}' });
  openSession(data.session.sessionId);
};

document.getElementById('back').onclick = async () => {
  eventSource?.close();
  currentSession = null;
  await loadSessions();
  show('dash');
};

document.getElementById('pair-form').onsubmit = async (e) => {
  e.preventDefault();
  els.detailError.textContent = '';
  try {
    const phone = new FormData(e.target).get('phone');
    const data = await api.request('/api/whatsapp/pair', {
      method: 'POST',
      body: JSON.stringify({ sessionId: currentSession, phoneNumber: phone })
    });
    els.pairCode.textContent = data.pairingCode;
  } catch (err) {
    els.detailError.textContent = err.message;
  }
};

document.getElementById('btn-reconnect').onclick = () =>
  api.request('/api/whatsapp/reconnect', { method: 'POST', body: JSON.stringify({ sessionId: currentSession }) })
    .then(refreshDetail).catch((err) => { els.detailError.textContent = err.message; });

document.getElementById('btn-disconnect').onclick = () =>
  api.request('/api/whatsapp/disconnect', { method: 'POST', body: JSON.stringify({ sessionId: currentSession }) })
    .then(refreshDetail).catch((err) => { els.detailError.textContent = err.message; });

document.getElementById('btn-delete').onclick = async () => {
  if (!confirm('Delete this WhatsApp session and its encrypted database?')) return;
  await api.request(`/api/whatsapp/session?sessionId=${currentSession}`, { method: 'DELETE' });
  currentSession = null;
  await loadSessions();
  show('dash');
};

boot();
