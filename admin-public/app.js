const el = {
  waStatusBadge: document.getElementById('waStatusBadge'),
  waStatusText: document.getElementById('waStatusText'),
  waDetailText: document.getElementById('waDetailText'),
  refreshBtn: document.getElementById('refreshBtn'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),
  adminMain: document.getElementById('adminMain'),
  kpiTotalAccounts: document.getElementById('kpiTotalAccounts'),
  kpiAccountSplit: document.getElementById('kpiAccountSplit'),
  kpiPending: document.getElementById('kpiPending'),
  kpiSentToday: document.getElementById('kpiSentToday'),
  kpiLimitInfo: document.getElementById('kpiLimitInfo'),
  kpiTotalSent: document.getElementById('kpiTotalSent'),
  kpiFfmpegState: document.getElementById('kpiFfmpegState'),
  reconnectBtn: document.getElementById('reconnectBtn'),
  logoutWaBtn: document.getElementById('logoutWaBtn'),
  qrBox: document.getElementById('qrBox'),
  accountsBody: document.getElementById('accountsBody'),
  pendingBody: document.getElementById('pendingBody'),
  auditList: document.getElementById('auditList'),
  adminToast: document.getElementById('adminToast'),
  adminLoginOverlay: document.getElementById('adminLoginOverlay'),
  adminLoginForm: document.getElementById('adminLoginForm'),
  adminEmailInput: document.getElementById('adminEmailInput'),
  adminPasswordInput: document.getElementById('adminPasswordInput'),
  adminLoginError: document.getElementById('adminLoginError'),
  adminLoginSubmitBtn: document.getElementById('adminLoginSubmitBtn')
};

let pollTimer = null;
let toastTimer = null;
let authRequired = false;

function showToast(message, isError = false) {
  if (toastTimer) clearTimeout(toastTimer);
  el.adminToast.textContent = message;
  el.adminToast.className = `toast${isError ? ' err' : ''}`;
  toastTimer = setTimeout(() => {
    el.adminToast.className = 'toast hidden';
  }, 4000);
}

async function fetchAdminJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Erro HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

function formatDateTime(ts) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ts));
  } catch {
    return '—';
  }
}

function showLoginOverlay() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  el.adminMain.classList.add('hidden');
  el.adminLoginOverlay.classList.remove('hidden');
  el.adminEmailInput.focus();
}

function hideLoginOverlay() {
  el.adminLoginOverlay.classList.add('hidden');
  el.adminLoginError.classList.add('hidden');
  el.adminMain.classList.remove('hidden');
}

function renderWhatsAppSection(wa, qrPayload) {
  el.waStatusBadge.dataset.phase = wa.phase || 'connecting';
  el.logoutWaBtn.classList.toggle('hidden', !wa.connected);

  if (wa.connected) {
    const idLabel = wa.me?.id?.split(':')[0] || 'aparelho vinculado';
    const nameLabel = wa.me?.name ? ` (${wa.me.name})` : '';
    el.waStatusText.textContent = `WhatsApp conectado`;
    el.waDetailText.textContent = `Sessão ativa em +${idLabel}${nameLabel}.`;
    el.qrBox.classList.add('hidden');
    el.qrBox.innerHTML = '';
    return;
  }

  el.waStatusText.textContent = wa.phase === 'qr' ? 'Aguardando leitura do QR' : 'WhatsApp desconectado';
  el.waDetailText.textContent =
    wa.phase === 'qr'
      ? 'Escaneie o QR Code abaixo no WhatsApp do celular (Aparelhos conectados > Conectar aparelho).'
      : `Estado atual da conexão: ${wa.phase}.`;

  if (qrPayload?.qrDataUrl) {
    el.qrBox.innerHTML = '';
    const img = document.createElement('img');
    img.src = qrPayload.qrDataUrl;
    img.alt = 'QR Code WhatsApp';
    const note = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = 'Aparelho não vinculado';
    const p = document.createElement('p');
    p.className = 'modal-desc';
    p.textContent = 'O QR é renovado automaticamente. Depois de ler no celular, as contas já poderão receber confirmações e figurinhas.';
    note.append(title, p);
    el.qrBox.append(img, note);
    el.qrBox.classList.remove('hidden');
  } else {
    el.qrBox.classList.add('hidden');
    el.qrBox.innerHTML = '';
  }
}

function renderSummary(summary, ffmpeg) {
  el.kpiTotalAccounts.textContent = String(summary.totalAccounts);
  el.kpiAccountSplit.textContent = `${summary.activeAccounts} ativas · ${summary.blockedAccounts} bloqueadas`;
  el.kpiPending.textContent = String(summary.pendingVerifications);
  el.kpiSentToday.textContent = String(summary.sentToday);
  el.kpiLimitInfo.textContent = `Padrão: ${summary.defaultDailyLimit} / dia (${summary.timezone})`;
  el.kpiTotalSent.textContent = String(summary.totalSentAllTime);
  el.kpiFfmpegState.textContent = ffmpeg?.ok ? 'FFmpeg (libwebp + libopus) pronto' : 'FFmpeg com aviso';
}

function renderAccounts(accounts) {
  el.accountsBody.innerHTML = '';
  if (!accounts || accounts.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'empty-cell';
    td.textContent = 'Nenhuma conta cadastrada ainda.';
    tr.appendChild(td);
    el.accountsBody.appendChild(tr);
    return;
  }

  for (const acc of accounts) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const strongName = document.createElement('strong');
    strongName.textContent = acc.name;
    nameTd.appendChild(strongName);

    const phoneTd = document.createElement('td');
    phoneTd.textContent = acc.formattedPhone;

    const quotaTd = document.createElement('td');
    quotaTd.textContent = `${acc.quota.used} / ${acc.quota.limit}`;

    const totalTd = document.createElement('td');
    totalTd.textContent = String(acc.totalSent);

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${acc.status === 'active' ? 'active' : 'blocked'}`;
    badge.textContent = acc.status === 'active' ? 'Ativa' : 'Bloqueada';
    statusTd.appendChild(badge);

    const limitTd = document.createElement('td');
    const limitWrap = document.createElement('div');
    limitWrap.className = 'limit-cell';
    const limitInput = document.createElement('input');
    limitInput.type = 'number';
    limitInput.min = '0';
    limitInput.max = '1000';
    limitInput.placeholder = 'Padrão';
    limitInput.value = acc.dailyLimit === null ? '' : String(acc.dailyLimit);
    limitInput.className = 'limit-input';
    const saveLimitBtn = document.createElement('button');
    saveLimitBtn.type = 'button';
    saveLimitBtn.className = 'mini-btn';
    saveLimitBtn.textContent = 'Salvar';
    saveLimitBtn.addEventListener('click', () => handleSaveLimit(acc.id, limitInput.value));
    limitWrap.append(limitInput, saveLimitBtn);
    limitTd.appendChild(limitWrap);

    const actionsTd = document.createElement('td');
    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'actions-cell';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mini-btn';
    resetBtn.textContent = 'Zerar hoje';
    resetBtn.addEventListener('click', () => handleResetQuota(acc.id));

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `mini-btn ${acc.status === 'active' ? 'danger' : 'ok'}`;
    toggleBtn.textContent = acc.status === 'active' ? 'Bloquear' : 'Ativar';
    toggleBtn.addEventListener('click', () =>
      handleToggleStatus(acc.id, acc.status === 'active' ? 'blocked' : 'active')
    );

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn danger';
    delBtn.textContent = 'Excluir';
    delBtn.addEventListener('click', () => handleDeleteAccount(acc));

    actionsWrap.append(resetBtn, toggleBtn, delBtn);
    actionsTd.appendChild(actionsWrap);

    tr.append(nameTd, phoneTd, quotaTd, totalTd, statusTd, limitTd, actionsTd);
    el.accountsBody.appendChild(tr);
  }
}

function renderPending(pendingList) {
  el.pendingBody.innerHTML = '';
  if (!pendingList || pendingList.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'empty-cell';
    td.textContent = 'Nenhuma verificação pendente no momento.';
    tr.appendChild(td);
    el.pendingBody.appendChild(tr);
    return;
  }

  for (const item of pendingList) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    nameTd.textContent = item.name;

    const phoneTd = document.createElement('td');
    phoneTd.textContent = item.formattedPhone;

    const stateTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${item.status === 'verified' ? 'active' : 'pending'}`;
    badge.textContent =
      item.status === 'verified' ? 'Confirmada (aguardando login)' : 'Aguardando WhatsApp';
    stateTd.appendChild(badge);

    const expTd = document.createElement('td');
    expTd.textContent = formatDateTime(item.expiresAt);

    const actTd = document.createElement('td');
    if (item.status === 'awaiting_confirmation') {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'mini-btn danger';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.addEventListener('click', () => handleCancelPending(item.id));
      actTd.appendChild(cancelBtn);
    } else {
      actTd.textContent = '—';
    }

    tr.append(nameTd, phoneTd, stateTd, expTd, actTd);
    el.pendingBody.appendChild(tr);
  }
}

function renderAuditLogs(logs) {
  el.auditList.innerHTML = '';
  if (!logs || logs.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-cell';
    li.textContent = 'Nenhum evento registrado ainda.';
    el.auditList.appendChild(li);
    return;
  }

  for (const entry of logs) {
    const li = document.createElement('li');
    li.className = 'audit-item';

    const meta = document.createElement('div');
    meta.className = 'audit-meta';
    const typeSpan = document.createElement('strong');
    typeSpan.textContent = entry.type;
    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatDateTime(entry.ts);
    meta.append(typeSpan, timeSpan);

    const detail = document.createElement('div');
    detail.textContent = entry.detail || entry.phone || '';

    li.append(meta, detail);
    el.auditList.appendChild(li);
  }
}

async function refreshOverview() {
  try {
    const overview = await fetchAdminJson('/api/admin/overview');
    let qrPayload = null;
    if (!overview.whatsapp.connected) {
      qrPayload = await fetchAdminJson('/api/admin/qr').catch(() => null);
    }
    renderWhatsAppSection(overview.whatsapp, qrPayload);
    renderSummary(overview.summary, overview.ffmpeg);
    renderAccounts(overview.accounts);
    renderPending(overview.pendingRegistrations);
    renderAuditLogs(overview.auditLogs);
  } catch (err) {
    if (err.status === 401) {
      showLoginOverlay();
      return;
    }
    showToast(err.message, true);
  }
}

async function handleSaveLimit(accountId, rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  const dailyLimit = trimmed === '' ? null : Number.parseInt(trimmed, 10);
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(accountId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dailyLimit })
    });
    showToast('Limite diário atualizado.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleResetQuota(accountId) {
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(accountId)}/reset-quota`, {
      method: 'POST'
    });
    showToast('Cota de hoje zerada com sucesso.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleToggleStatus(accountId, nextStatus) {
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(accountId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus })
    });
    showToast(nextStatus === 'blocked' ? 'Conta bloqueada.' : 'Conta reativada.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteAccount(acc) {
  if (!window.confirm(`Excluir permanentemente a conta de ${acc.name} (${acc.formattedPhone})?`)) {
    return;
  }
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(acc.id)}`, {
      method: 'DELETE'
    });
    showToast('Conta removida.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleCancelPending(pendingId) {
  try {
    await fetchAdminJson(`/api/admin/pending/${encodeURIComponent(pendingId)}/cancel`, {
      method: 'POST'
    });
    showToast('Verificação pendente cancelada.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  refreshOverview();
  pollTimer = setInterval(() => {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.classList?.contains('limit-input')) {
      return;
    }
    refreshOverview();
  }, 5000);
}

function bindEvents() {
  el.refreshBtn.addEventListener('click', refreshOverview);

  el.reconnectBtn.addEventListener('click', async () => {
    el.reconnectBtn.disabled = true;
    try {
      await fetchAdminJson('/api/admin/whatsapp/reconnect', { method: 'POST' });
      showToast('Reconexão solicitada.');
      await refreshOverview();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      el.reconnectBtn.disabled = false;
    }
  });

  el.logoutWaBtn.addEventListener('click', async () => {
    if (!window.confirm('Desconectar o WhatsApp atual e limpar a sessão para ler outro QR Code?')) {
      return;
    }
    el.logoutWaBtn.disabled = true;
    try {
      await fetchAdminJson('/api/admin/whatsapp/logout', { method: 'POST' });
      showToast('Sessão encerrada. Novo QR será gerado.');
      await refreshOverview();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      el.logoutWaBtn.disabled = false;
    }
  });

  el.adminLogoutBtn.addEventListener('click', async () => {
    await fetchAdminJson('/api/admin/auth/logout', { method: 'POST' }).catch(() => {});
    if (authRequired) {
      showLoginOverlay();
    }
  });

  el.adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.adminLoginError.classList.add('hidden');
    el.adminLoginSubmitBtn.disabled = true;
    try {
      await fetchAdminJson('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: el.adminEmailInput.value.trim(),
          password: el.adminPasswordInput.value
        })
      });
      el.adminPasswordInput.value = '';
      hideLoginOverlay();
      el.adminLogoutBtn.classList.remove('hidden');
      startPolling();
    } catch (err) {
      el.adminLoginError.textContent = err.message || 'Credenciais inválidas.';
      el.adminLoginError.classList.remove('hidden');
    } finally {
      el.adminLoginSubmitBtn.disabled = false;
    }
  });
}

async function init() {
  bindEvents();
  try {
    const auth = await fetchAdminJson('/api/admin/auth/check');
    authRequired = Boolean(auth.authRequired);
    el.adminLogoutBtn.classList.toggle('hidden', !authRequired);
    if (auth.authRequired && !auth.authenticated) {
      showLoginOverlay();
      return;
    }
  } catch {
    // ignore check error and proceed to overview which enforces auth
  }
  hideLoginOverlay();
  startPolling();
}

init();
