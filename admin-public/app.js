const el = {
  waStatusBadge: document.getElementById('waStatusBadge'),
  waStatusText: document.getElementById('waStatusText'),
  waDetailText: document.getElementById('waDetailText'),
  refreshBtn: document.getElementById('refreshBtn'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),
  adminMain: document.getElementById('adminMain'),

  kpiWaCard: document.getElementById('kpiWaCard'),
  kpiWaState: document.getElementById('kpiWaState'),
  kpiWaPhone: document.getElementById('kpiWaPhone'),
  kpiActiveAccounts: document.getElementById('kpiActiveAccounts'),
  kpiAccountsMeta: document.getElementById('kpiAccountsMeta'),
  kpiSentToday: document.getElementById('kpiSentToday'),
  kpiQueueSummary: document.getElementById('kpiQueueSummary'),
  kpiSecurityCard: document.getElementById('kpiSecurityCard'),
  kpiActiveBans: document.getElementById('kpiActiveBans'),
  kpiBlockedRequests: document.getElementById('kpiBlockedRequests'),

  accountsSubtitle: document.getElementById('accountsSubtitle'),
  accountSearchInput: document.getElementById('accountSearchInput'),
  accountStatusFilter: document.getElementById('accountStatusFilter'),
  accountsBody: document.getElementById('accountsBody'),

  pendingCountBadge: document.getElementById('pendingCountBadge'),
  pendingBody: document.getElementById('pendingBody'),

  reconnectBtn: document.getElementById('reconnectBtn'),
  logoutWaBtn: document.getElementById('logoutWaBtn'),
  qrBox: document.getElementById('qrBox'),

  ffmpegDetailText: document.getElementById('ffmpegDetailText'),
  queueHealthBadge: document.getElementById('queueHealthBadge'),
  queueActiveVal: document.getElementById('queueActiveVal'),
  queueQueuedVal: document.getElementById('queueQueuedVal'),
  bansCountBadge: document.getElementById('bansCountBadge'),
  activeBansList: document.getElementById('activeBansList'),
  manualBanForm: document.getElementById('manualBanForm'),
  banIpInput: document.getElementById('banIpInput'),
  banDurationInput: document.getElementById('banDurationInput'),
  banReasonInput: document.getElementById('banReasonInput'),
  banSubmitBtn: document.getElementById('banSubmitBtn'),
  securityEventsList: document.getElementById('securityEventsList'),

  auditList: document.getElementById('auditList'),
  adminToast: document.getElementById('adminToast'),

  adminAuthOverlay: document.getElementById('adminAuthOverlay'),
  adminLoginForm: document.getElementById('adminLoginForm'),
  adminHoneypotInput: document.getElementById('adminHoneypotInput'),
  adminEmailInput: document.getElementById('adminEmailInput'),
  adminPasswordInput: document.getElementById('adminPasswordInput'),
  adminLoginError: document.getElementById('adminLoginError'),
  adminLoginSubmitBtn: document.getElementById('adminLoginSubmitBtn')
};

let pollTimer = null;
let toastTimer = null;
let authRequired = false;
let formLoadedAt = Date.now();
let cachedAccounts = [];

function showToast(message, isError = false) {
  if (toastTimer) clearTimeout(toastTimer);
  el.adminToast.textContent = message;
  el.adminToast.className = `toast${isError ? ' err' : ''}`;
  toastTimer = setTimeout(() => {
    el.adminToast.className = 'toast hidden';
  }, 4200);
}

function parseRetryAfter(res, data) {
  const headerVal = res.headers?.get('Retry-After');
  if (headerVal) {
    const asNumber = Number.parseInt(headerVal, 10);
    if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
    const asDate = Date.parse(headerVal);
    if (Number.isFinite(asDate)) {
      const diff = Math.ceil((asDate - Date.now()) / 1000);
      if (diff > 0) return diff;
    }
  }
  const bodySec = Number(data?.retryAfterSec ?? data?.retryAfter);
  if (Number.isFinite(bodySec) && bodySec > 0) return Math.ceil(bodySec);
  return null;
}

function formatDurationPt(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'alguns instantes';
  const total = Math.ceil(seconds);
  if (total < 60) return `${total} segundo${total === 1 ? '' : 's'}`;
  const mins = Math.ceil(total / 60);
  if (mins < 60) return `${mins} minuto${mins === 1 ? '' : 's'}`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}min` : `${hours}h`;
}

async function fetchAdminJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfterSec = parseRetryAfter(res, data);
    let message = data.error || `Erro HTTP ${res.status}`;
    if (res.status === 429) {
      message = retryAfterSec
        ? `Muitas tentativas. Tente novamente em ${formatDurationPt(retryAfterSec)}.`
        : data.error || 'Muitas tentativas. Aguarde alguns instantes e tente novamente.';
    }
    const err = new Error(message);
    err.status = res.status;
    err.code = data.code;
    err.retryAfterSec = retryAfterSec;
    throw err;
  }
  return data;
}

async function fetchWithFallback(primaryUrl, primaryOptions, fallbackUrl, fallbackOptions) {
  try {
    return await fetchAdminJson(primaryUrl, primaryOptions);
  } catch (err) {
    if (err.status === 404 && fallbackUrl) {
      return await fetchAdminJson(fallbackUrl, fallbackOptions || primaryOptions);
    }
    throw err;
  }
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

function formatRemainingTime(ban) {
  if (Number.isFinite(Number(ban.remainingSec))) {
    return formatDurationPt(Number(ban.remainingSec));
  }
  if (Number.isFinite(Number(ban.ttlSec))) {
    return formatDurationPt(Number(ban.ttlSec));
  }
  if (ban.expiresAt) {
    const diffSec = Math.ceil((new Date(ban.expiresAt).getTime() - Date.now()) / 1000);
    return diffSec > 0 ? formatDurationPt(diffSec) : 'expirando';
  }
  return 'temporário';
}

function showLoginOverlay() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  formLoadedAt = Date.now();
  el.adminMain.classList.add('hidden');
  el.adminAuthOverlay.classList.remove('hidden');
  el.adminEmailInput.focus();
}

function hideLoginOverlay() {
  el.adminAuthOverlay.classList.add('hidden');
  el.adminLoginError.classList.add('hidden');
  el.adminMain.classList.remove('hidden');
}

function renderWhatsAppSection(wa, qrPayload) {
  const phase = wa?.phase || (wa?.connected ? 'open' : 'connecting');
  el.waStatusBadge.dataset.phase = phase;
  el.logoutWaBtn.classList.toggle('hidden', !wa?.connected);

  if (wa?.connected) {
    const idLabel = wa.me?.id?.split(':')[0] || '';
    const phoneDisplay = idLabel ? `+${idLabel}` : 'Aparelho vinculado';
    const nameLabel = wa.me?.name ? ` (${wa.me.name})` : '';
    el.waStatusText.textContent = 'WhatsApp conectado';
    el.waDetailText.textContent = `Sessão ativa em ${phoneDisplay}${nameLabel}.`;
    el.kpiWaState.textContent = 'Conectado';
    el.kpiWaPhone.textContent = `${phoneDisplay}${nameLabel}`;
    el.kpiWaCard.dataset.tone = 'emerald';
    el.qrBox.classList.add('hidden');
    el.qrBox.innerHTML = '';
    return;
  }

  const isQr = phase === 'qr' || Boolean(qrPayload?.qrDataUrl || qrPayload?.qrSvg);
  el.waStatusText.textContent = isQr ? 'Aguardando QR' : 'Desconectado';
  el.kpiWaState.textContent = isQr ? 'Aguardando QR' : 'Desconectado';
  el.kpiWaPhone.textContent = isQr ? 'Escaneie no celular' : `Fase: ${phase}`;
  el.kpiWaCard.dataset.tone = isQr ? 'amber' : 'danger';

  el.waDetailText.textContent = isQr
    ? 'Escaneie o QR Code no WhatsApp (Aparelhos conectados > Conectar aparelho).'
    : `Sem sessão ativa no momento (estado: ${phase}).`;

  if (qrPayload?.qrDataUrl || qrPayload?.qrSvg) {
    el.qrBox.innerHTML = '';
    if (qrPayload.qrDataUrl) {
      const img = document.createElement('img');
      img.src = qrPayload.qrDataUrl;
      img.alt = 'QR Code para conectar WhatsApp';
      el.qrBox.appendChild(img);
    } else if (qrPayload.qrSvg) {
      const wrap = document.createElement('div');
      wrap.innerHTML = qrPayload.qrSvg;
      el.qrBox.appendChild(wrap);
    }

    const note = document.createElement('div');
    const title = document.createElement('strong');
    title.className = 'qr-note-title';
    title.textContent = 'Vincule o aparelho remetente';
    const p = document.createElement('p');
    p.className = 'qr-note-desc';
    p.textContent = 'O QR é renovado automaticamente. Após a leitura, confirmações e figurinhas voltam a operar.';
    note.append(title, p);
    el.qrBox.appendChild(note);
    el.qrBox.classList.remove('hidden');
  } else {
    el.qrBox.classList.add('hidden');
    el.qrBox.innerHTML = '';
  }
}

function renderSummary(summary = {}, ffmpeg = {}, queue = null, security = null) {
  const activeAccounts = Number(summary.activeAccounts ?? 0);
  const totalAccounts = Number(summary.totalAccounts ?? 0);
  const pendingCount = Number(summary.pendingVerifications ?? 0);
  const sentToday = Number(summary.sentToday ?? 0);
  const defaultLimit = summary.defaultDailyLimit ?? 2;

  el.kpiActiveAccounts.textContent = String(activeAccounts);
  el.kpiAccountsMeta.textContent = `${totalAccounts} total · ${pendingCount} pendente${pendingCount === 1 ? '' : 's'}`;

  el.kpiSentToday.textContent = String(sentToday);
  const qActive = Number(queue?.active ?? 0);
  const qMax = Number(queue?.maxConcurrent ?? 0);
  const qQueued = Number(queue?.queued ?? 0);
  const qMaxDepth = Number(queue?.maxQueueDepth ?? 0);

  if (queue) {
    el.kpiQueueSummary.textContent = `Fila FFmpeg: ${qActive}/${qMax} · ${qQueued} aguardando`;
    el.queueActiveVal.textContent = `${qActive} / ${qMax}`;
    el.queueQueuedVal.textContent = qMaxDepth > 0 ? `${qQueued} / ${qMaxDepth}` : String(qQueued);
    const congested = qQueued > 0 || (qMax > 0 && qActive >= qMax);
    el.queueHealthBadge.className = `badge ${congested ? 'pending' : 'active'}`;
    el.queueHealthBadge.textContent = congested ? 'Em carga' : 'Disponível';
  } else {
    el.kpiQueueSummary.textContent = `Padrão: ${defaultLimit}/dia · ${ffmpeg?.ok ? 'FFmpeg pronto' : 'FFmpeg aviso'}`;
    el.queueActiveVal.textContent = '0 / —';
    el.queueQueuedVal.textContent = '0';
    el.queueHealthBadge.className = `badge ${ffmpeg?.ok ? 'active' : 'pending'}`;
    el.queueHealthBadge.textContent = ffmpeg?.ok ? 'Pronto' : 'Aviso';
  }

  el.ffmpegDetailText.textContent = ffmpeg?.ok
    ? `FFmpeg pronto (libwebp + libopus) · Limite padrão ${defaultLimit}/dia.`
    : 'FFmpeg com aviso — verifique a disponibilidade de codecs.';

  el.accountsSubtitle.textContent = `Limite padrão: ${defaultLimit} figurinhas/dia (${summary.timezone || 'UTC'}) · Total histórico: ${summary.totalSentAllTime ?? 0}.`;

  const bans = Array.isArray(security?.activeBans) ? security.activeBans : [];
  const blockedTotal = Number(
    security?.blockedRequests ??
    security?.totalBlocked ??
    security?.blockedCount ??
    security?.stats?.blockedRequests ??
    0
  );
  el.kpiActiveBans.textContent = String(bans.length);
  el.kpiBlockedRequests.textContent = `${bans.length} banido${bans.length === 1 ? '' : 's'} · ${blockedTotal} bloqueio${blockedTotal === 1 ? '' : 's'}`;
  el.kpiSecurityCard.dataset.tone = bans.length > 0 ? 'amber' : 'neutral';
}

function getFilteredAccounts() {
  const query = (el.accountSearchInput.value || '').trim().toLowerCase();
  const statusFilter = el.accountStatusFilter.value || 'all';

  return cachedAccounts.filter((acc) => {
    if (statusFilter !== 'all' && acc.status !== statusFilter) return false;
    if (!query) return true;
    const haystack = `${acc.name || ''} ${acc.formattedPhone || ''} ${acc.phone || ''}`.toLowerCase();
    return haystack.includes(query);
  });
}

function renderAccounts(accounts) {
  if (Array.isArray(accounts)) {
    cachedAccounts = accounts;
  }

  const filtered = getFilteredAccounts();
  el.accountsBody.innerHTML = '';

  if (filtered.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'empty-cell';
    td.textContent =
      cachedAccounts.length === 0
        ? 'Nenhuma conta cadastrada ainda.'
        : 'Nenhuma conta corresponde ao filtro atual.';
    tr.appendChild(td);
    el.accountsBody.appendChild(tr);
    return;
  }

  for (const acc of filtered) {
    const tr = document.createElement('tr');

    // User identity
    const userTd = document.createElement('td');
    const identity = document.createElement('div');
    identity.className = 'account-identity';
    const nameEl = document.createElement('span');
    nameEl.className = 'account-name';
    nameEl.textContent = acc.name;
    const phoneEl = document.createElement('span');
    phoneEl.className = 'account-phone mono';
    phoneEl.textContent = acc.formattedPhone || acc.phone || '—';
    identity.append(nameEl, phoneEl);
    userTd.appendChild(identity);

    // Status badge
    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${acc.status === 'active' ? 'active' : 'blocked'}`;
    badge.textContent = acc.status === 'active' ? 'Ativa' : 'Suspensa';
    statusTd.appendChild(badge);

    // Quota used/limit + bar + total
    const quotaTd = document.createElement('td');
    const quotaWrap = document.createElement('div');
    quotaWrap.className = 'quota-cell';
    const used = Number(acc.quota?.used ?? 0);
    const limit = Number(acc.quota?.limit ?? 0);
    const ratio = limit > 0 ? Math.min(1, used / limit) : 0;

    const nums = document.createElement('span');
    nums.className = 'quota-numbers mono';
    nums.textContent = `${used} / ${limit}`;

    const bar = document.createElement('div');
    bar.className = 'quota-bar';
    const fill = document.createElement('div');
    fill.className = `quota-bar-fill${ratio >= 1 ? ' full' : ratio >= 0.75 ? ' near' : ''}`;
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);

    const totalEl = document.createElement('span');
    totalEl.className = 'quota-total mono';
    totalEl.textContent = `Total: ${acc.totalSent ?? 0}`;

    quotaWrap.append(nums, bar, totalEl);
    quotaTd.appendChild(quotaWrap);

    // Inline daily limit editor
    const limitTd = document.createElement('td');
    const limitWrap = document.createElement('div');
    limitWrap.className = 'limit-cell';
    const limitInput = document.createElement('input');
    limitInput.type = 'number';
    limitInput.min = '0';
    limitInput.max = '1000';
    limitInput.placeholder = 'Padrão';
    limitInput.value = acc.dailyLimit === null || acc.dailyLimit === undefined ? '' : String(acc.dailyLimit);
    limitInput.className = 'limit-input mono';
    limitInput.setAttribute('aria-label', `Limite diário de ${acc.name}`);
    const saveLimitBtn = document.createElement('button');
    saveLimitBtn.type = 'button';
    saveLimitBtn.className = 'mini-btn';
    saveLimitBtn.textContent = 'Salvar';
    saveLimitBtn.addEventListener('click', () => handleSaveLimit(acc.id, limitInput.value));
    limitWrap.append(limitInput, saveLimitBtn);
    limitTd.appendChild(limitWrap);

    // Actions: Resetar cota, Suspender/Ativar, Revogar sessões, Excluir
    const actionsTd = document.createElement('td');
    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'actions-cell';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mini-btn';
    resetBtn.textContent = 'Resetar cota';
    resetBtn.addEventListener('click', () => handleResetQuota(acc.id));

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `mini-btn ${acc.status === 'active' ? 'warn' : 'ok'}`;
    toggleBtn.textContent = acc.status === 'active' ? 'Suspender' : 'Ativar';
    toggleBtn.addEventListener('click', () =>
      handleToggleStatus(acc.id, acc.status === 'active' ? 'blocked' : 'active')
    );

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'mini-btn';
    revokeBtn.textContent = 'Revogar sessões';
    revokeBtn.addEventListener('click', () => handleRevokeSessions(acc));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn danger';
    delBtn.textContent = 'Excluir';
    delBtn.addEventListener('click', () => handleDeleteAccount(acc));

    actionsWrap.append(resetBtn, toggleBtn, revokeBtn, delBtn);
    actionsTd.appendChild(actionsWrap);

    tr.append(userTd, statusTd, quotaTd, limitTd, actionsTd);
    el.accountsBody.appendChild(tr);
  }
}

function renderPending(pendingList) {
  const list = Array.isArray(pendingList) ? pendingList : [];
  el.pendingCountBadge.textContent = String(list.length);
  el.pendingBody.innerHTML = '';

  if (list.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'empty-cell';
    td.textContent = 'Nenhum cadastro pendente no momento.';
    tr.appendChild(td);
    el.pendingBody.appendChild(tr);
    return;
  }

  for (const item of list) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameStrong = document.createElement('strong');
    nameStrong.textContent = item.name;
    nameTd.appendChild(nameStrong);

    const phoneTd = document.createElement('td');
    phoneTd.className = 'mono';
    phoneTd.textContent = item.formattedPhone || item.phone || '—';

    const stateTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${item.status === 'verified' ? 'active' : 'pending'}`;
    badge.textContent =
      item.status === 'verified' ? 'Confirmada' : 'Aguardando WhatsApp';
    stateTd.appendChild(badge);

    const expTd = document.createElement('td');
    expTd.className = 'mono';
    expTd.textContent = formatDateTime(item.expiresAt);

    const actTd = document.createElement('td');
    if (item.status === 'awaiting_confirmation' || item.status === 'pending') {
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

function renderSecurityPanel(security) {
  const bans = Array.isArray(security?.activeBans) ? security.activeBans : [];
  const events = Array.isArray(security?.recentEvents) ? security.recentEvents : [];

  el.bansCountBadge.textContent = String(bans.length);
  el.activeBansList.innerHTML = '';

  if (bans.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-item';
    li.textContent = 'Nenhum IP banido no momento.';
    el.activeBansList.appendChild(li);
  } else {
    for (const ban of bans) {
      const li = document.createElement('li');
      li.className = 'ban-item';

      const info = document.createElement('div');
      info.className = 'ban-info';
      const ipSpan = document.createElement('span');
      ipSpan.className = 'ban-ip mono';
      ipSpan.textContent = ban.ip || 'IP desconhecido';
      const metaSpan = document.createElement('span');
      metaSpan.className = 'ban-meta';
      const reason = ban.reason || 'Bloqueio automático';
      metaSpan.textContent = `${reason} · restante: ${formatRemainingTime(ban)}`;
      info.append(ipSpan, metaSpan);

      const unbanBtn = document.createElement('button');
      unbanBtn.type = 'button';
      unbanBtn.className = 'mini-btn ok';
      unbanBtn.textContent = 'Desbanir';
      unbanBtn.addEventListener('click', () => handleUnbanIp(ban.ip));

      li.append(info, unbanBtn);
      el.activeBansList.appendChild(li);
    }
  }

  el.securityEventsList.innerHTML = '';
  if (events.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-item';
    li.textContent = 'Nenhum evento de segurança recente.';
    el.securityEventsList.appendChild(li);
    return;
  }

  for (const ev of events) {
    const li = document.createElement('li');
    li.className = 'feed-item';

    const head = document.createElement('div');
    head.className = 'feed-head';
    const typeSpan = document.createElement('span');
    typeSpan.className = 'feed-type';
    typeSpan.textContent = ev.type || ev.event || 'evento';
    const timeSpan = document.createElement('span');
    timeSpan.className = 'feed-time mono';
    timeSpan.textContent = formatDateTime(ev.ts || ev.timestamp || ev.at);
    head.append(typeSpan, timeSpan);

    const detail = document.createElement('div');
    detail.className = 'feed-detail';
    const parts = [ev.ip, ev.reason || ev.detail || ev.message || ev.path].filter(Boolean);
    detail.textContent = parts.join(' · ') || '—';

    li.append(head, detail);
    el.securityEventsList.appendChild(li);
  }
}

function renderAuditLogs(logs) {
  el.auditList.innerHTML = '';
  if (!logs || logs.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-item';
    li.textContent = 'Nenhum evento registrado ainda.';
    el.auditList.appendChild(li);
    return;
  }

  for (const entry of logs) {
    const li = document.createElement('li');
    li.className = 'feed-item';

    const head = document.createElement('div');
    head.className = 'feed-head';
    const typeSpan = document.createElement('span');
    typeSpan.className = 'feed-type';
    typeSpan.textContent = entry.type || 'evento';
    const timeSpan = document.createElement('span');
    timeSpan.className = 'feed-time mono';
    timeSpan.textContent = formatDateTime(entry.ts);
    head.append(typeSpan, timeSpan);

    const detail = document.createElement('div');
    detail.className = 'feed-detail';
    detail.textContent = entry.detail || entry.phone || '—';

    li.append(head, detail);
    el.auditList.appendChild(li);
  }
}

async function refreshOverview() {
  try {
    const overview = await fetchAdminJson('/api/admin/overview');
    let qrPayload = null;
    if (!overview.whatsapp?.connected) {
      qrPayload = await fetchAdminJson('/api/admin/qr').catch(() => null);
    }

    let securityData = overview.security || null;
    let queueData = overview.queue || null;

    if (!securityData) {
      const secFallback = await fetchAdminJson('/api/admin/security').catch(() => null);
      if (secFallback) {
        securityData = secFallback.security || secFallback;
        if (!queueData && secFallback.queue) {
          queueData = secFallback.queue;
        }
      }
    }

    renderWhatsAppSection(overview.whatsapp, qrPayload);
    renderSummary(overview.summary, overview.ffmpeg, queueData, securityData);
    renderAccounts(overview.accounts);
    renderPending(overview.pendingRegistrations);
    renderSecurityPanel(securityData);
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
    showToast('Cota de hoje resetada com sucesso.');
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
    showToast(nextStatus === 'blocked' ? 'Conta suspensa.' : 'Conta reativada.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleRevokeSessions(acc) {
  if (!window.confirm(`Revogar todas as sessões ativas de ${acc.name}?`)) {
    return;
  }
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(acc.id)}/revoke-sessions`, {
      method: 'POST'
    });
    showToast('Sessões da conta revogadas.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteAccount(acc) {
  if (!window.confirm(`Excluir permanentemente a conta de ${acc.name} (${acc.formattedPhone || acc.phone})?`)) {
    return;
  }
  try {
    await fetchAdminJson(`/api/admin/accounts/${encodeURIComponent(acc.id)}`, {
      method: 'DELETE'
    });
    showToast('Conta excluída.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleCancelPending(pendingId) {
  const encoded = encodeURIComponent(pendingId);
  try {
    await fetchWithFallback(
      `/api/admin/pending/${encoded}/cancel`,
      { method: 'POST' },
      `/api/admin/pending/${encoded}`,
      { method: 'DELETE' }
    );
    showToast('Cadastro pendente cancelado.');
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleUnbanIp(ip) {
  try {
    await fetchAdminJson('/api/admin/security/unban', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip })
    });
    showToast(`IP ${ip} desbanido.`);
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleManualBan(e) {
  e.preventDefault();
  const ip = el.banIpInput.value.trim();
  const reason = el.banReasonInput.value.trim() || 'Banimento manual pelo administrador';
  const durationSec = Number.parseInt(el.banDurationInput.value, 10) || 3600;
  if (!ip) {
    showToast('Informe um endereço IP válido.', true);
    return;
  }

  el.banSubmitBtn.disabled = true;
  try {
    await fetchAdminJson('/api/admin/security/ban', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, reason, durationSec })
    });
    el.banIpInput.value = '';
    el.banReasonInput.value = '';
    showToast(`IP ${ip} banido por ${formatDurationPt(durationSec)}.`);
    await refreshOverview();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    el.banSubmitBtn.disabled = false;
  }
}

function isUserEditingField() {
  const active = document.activeElement;
  if (!active) return false;
  if (active.classList?.contains('limit-input')) return true;
  if (el.manualBanForm.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
    return true;
  }
  return false;
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  refreshOverview();
  pollTimer = setInterval(() => {
    if (isUserEditingField()) return;
    refreshOverview();
  }, 5000);
}

function bindEvents() {
  el.refreshBtn.addEventListener('click', refreshOverview);
  el.accountSearchInput.addEventListener('input', () => renderAccounts());
  el.accountStatusFilter.addEventListener('change', () => renderAccounts());
  el.manualBanForm.addEventListener('submit', handleManualBan);

  el.reconnectBtn.addEventListener('click', async () => {
    el.reconnectBtn.disabled = true;
    try {
      await fetchWithFallback(
        '/api/admin/whatsapp/reconnect',
        { method: 'POST' },
        '/api/admin/reconnect',
        { method: 'POST' }
      );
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
      await fetchWithFallback(
        '/api/admin/whatsapp/logout',
        { method: 'POST' },
        '/api/admin/logout',
        { method: 'POST' }
      );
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
          password: el.adminPasswordInput.value,
          website: el.adminHoneypotInput.value,
          formLoadedAt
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
    // Proceed to overview, which enforces auth if required.
  }
  hideLoginOverlay();
  startPolling();
}

init();
