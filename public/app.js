const state = {
  visualFile: null,
  visualUrl: null,
  visualKind: null, // 'video' | 'image'
  visualHasAudio: true,
  visualDuration: 60,
  audioFile: null,
  audioUrl: null,
  audioDuration: 60,
  audioSource: 'video', // 'video' | 'upload'
  fit: 'contain',
  zoom: 1,
  cropX: 50,
  cropY: 50,
  mediaNaturalWidth: 0,
  mediaNaturalHeight: 0,
  startTime: 0,
  duration: 5,
  audioStartTime: 0,
  playing: false,
  muted: false,
  rafId: null,
  demoPlaying: true,
  demoRafId: null,
  demoStartPerf: 0,
  limits: {
    minDurationSec: 0.5,
    maxDurationSec: 10,
    defaultDurationSec: 5,
    maxUploadMb: 25,
    defaultDailyLimit: 2
  },
  whatsapp: {
    phase: 'connecting',
    connected: false
  },
  account: null,
  authTab: 'login',
  formLoadedAt: Date.now(),
  pendingReg: null
};

const PENDING_STORAGE_KEY = 'audio_sticker_pending_reg';

const el = {
  waStatusBadge: document.getElementById('waStatusBadge'),
  statusText: document.getElementById('statusText'),
  quotaPill: document.getElementById('quotaPill'),
  openPlansBtn: document.getElementById('openPlansBtn'),
  planBadgeBtn: document.getElementById('planBadgeBtn'),
  openLoginBtn: document.getElementById('openLoginBtn'),
  openRegisterBtn: document.getElementById('openRegisterBtn'),
  heroLoginBtn: document.getElementById('heroLoginBtn'),
  heroRegisterBtn: document.getElementById('heroRegisterBtn'),
  landingPlanFreeBtn: document.getElementById('landingPlanFreeBtn'),
  landingPlanProBtn: document.getElementById('landingPlanProBtn'),
  landingView: document.getElementById('landingView'),
  studioView: document.getElementById('studioView'),
  landingDailyLimit: document.getElementById('landingDailyLimit'),
  demoPlayBtn: document.getElementById('demoPlayBtn'),
  demoPlayIcon: document.getElementById('demoPlayIcon'),
  demoWaveform: document.getElementById('demoWaveform'),
  demoProgressBar: document.getElementById('demoProgressBar'),
  demoClock: document.getElementById('demoClock'),
  accountPill: document.getElementById('accountPill'),
  accountLabel: document.getElementById('accountLabel'),
  logoutAccountBtn: document.getElementById('logoutAccountBtn'),
  maxUploadLabel: document.getElementById('maxUploadLabel'),
  defaultLimitLabel: document.getElementById('defaultLimitLabel'),
  visualDropzone: document.getElementById('visualDropzone'),
  visualInput: document.getElementById('visualInput'),
  visualEmpty: document.getElementById('visualEmpty'),
  visualSelected: document.getElementById('visualSelected'),
  visualFileName: document.getElementById('visualFileName'),
  visualFileDetails: document.getElementById('visualFileDetails'),
  audioSourceRadios: [...document.querySelectorAll('input[name="audioSource"]')],
  audioSourceHint: document.getElementById('audioSourceHint'),
  videoAudioInfo: document.getElementById('videoAudioInfo'),
  externalAudioBox: document.getElementById('externalAudioBox'),
  audioDropzone: document.getElementById('audioDropzone'),
  audioInput: document.getElementById('audioInput'),
  audioEmpty: document.getElementById('audioEmpty'),
  audioSelected: document.getElementById('audioSelected'),
  audioFileName: document.getElementById('audioFileName'),
  audioFileDetails: document.getElementById('audioFileDetails'),
  visualStartCard: document.getElementById('visualStartCard'),
  startTimeRange: document.getElementById('startTimeRange'),
  startTimeOut: document.getElementById('startTimeOut'),
  durationRange: document.getElementById('durationRange'),
  durationOut: document.getElementById('durationOut'),
  audioStartCard: document.getElementById('audioStartCard'),
  audioStartRange: document.getElementById('audioStartRange'),
  audioStartOut: document.getElementById('audioStartOut'),
  fitRadios: [...document.querySelectorAll('input[name="fit"]')],
  zoomRange: document.getElementById('zoomRange'),
  zoomOut: document.getElementById('zoomOut'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomResetBtn: document.getElementById('zoomResetBtn'),
  cropControlsBox: document.getElementById('cropControlsBox'),
  cropPresetBtns: [...document.querySelectorAll('[data-crop-x]')],
  cropXCard: document.getElementById('cropXCard'),
  cropYCard: document.getElementById('cropYCard'),
  cropXRange: document.getElementById('cropXRange'),
  cropXOut: document.getElementById('cropXOut'),
  cropYRange: document.getElementById('cropYRange'),
  cropYOut: document.getElementById('cropYOut'),
  dragHint: document.getElementById('dragHint'),
  packNameInput: document.getElementById('packNameInput'),
  packAuthorInput: document.getElementById('packAuthorInput'),
  stickerFrame: document.getElementById('stickerFrame'),
  previewPlaceholder: document.getElementById('previewPlaceholder'),
  previewVideo: document.getElementById('previewVideo'),
  previewImage: document.getElementById('previewImage'),
  previewAudio: document.getElementById('previewAudio'),
  soundIndicator: document.getElementById('soundIndicator'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  muteBtn: document.getElementById('muteBtn'),
  loopProgress: document.getElementById('loopProgress'),
  loopClock: document.getElementById('loopClock'),
  stageFileBadge: document.getElementById('stageFileBadge'),
  stageDurationBadge: document.getElementById('stageDurationBadge'),
  stageAudioBadge: document.getElementById('stageAudioBadge'),
  authGateCard: document.getElementById('authGateCard'),
  openAuthInlineBtn: document.getElementById('openAuthInlineBtn'),
  destinationCard: document.getElementById('destinationCard'),
  lockedDestPhone: document.getElementById('lockedDestPhone'),
  lockedDestName: document.getElementById('lockedDestName'),
  destQuotaBadge: document.getElementById('destQuotaBadge'),
  quotaUpgradeBanner: document.getElementById('quotaUpgradeBanner'),
  openPlansFromQuotaBtn: document.getElementById('openPlansFromQuotaBtn'),
  sendBtn: document.getElementById('sendBtn'),
  sendBtnLabel: document.getElementById('sendBtnLabel'),
  feedbackBox: document.getElementById('feedbackBox'),
  plansModal: document.getElementById('plansModal'),
  plansBackdrop: document.getElementById('plansBackdrop'),
  closePlansBtn: document.getElementById('closePlansBtn'),
  plansCurrentNote: document.getElementById('plansCurrentNote'),
  authModal: document.getElementById('authModal'),
  authBackdrop: document.getElementById('authBackdrop'),
  closeAuthBtn: document.getElementById('closeAuthBtn'),
  authTabs: document.getElementById('authTabs'),
  tabLoginBtn: document.getElementById('tabLoginBtn'),
  tabRegisterBtn: document.getElementById('tabRegisterBtn'),
  loginForm: document.getElementById('loginForm'),
  loginWebsiteTrap: document.getElementById('loginWebsiteTrap'),
  loginPhoneInput: document.getElementById('loginPhoneInput'),
  loginPasswordInput: document.getElementById('loginPasswordInput'),
  loginError: document.getElementById('loginError'),
  loginSubmitBtn: document.getElementById('loginSubmitBtn'),
  registerForm: document.getElementById('registerForm'),
  regWebsiteTrap: document.getElementById('regWebsiteTrap'),
  regNameInput: document.getElementById('regNameInput'),
  regPhoneInput: document.getElementById('regPhoneInput'),
  regNormalizedBadge: document.getElementById('regNormalizedBadge'),
  regPasswordInput: document.getElementById('regPasswordInput'),
  regError: document.getElementById('regError'),
  regSubmitBtn: document.getElementById('regSubmitBtn'),
  pendingBox: document.getElementById('pendingBox'),
  pendingPhoneText: document.getElementById('pendingPhoneText'),
  pendingStatusTitle: document.getElementById('pendingStatusTitle'),
  pendingStatusDesc: document.getElementById('pendingStatusDesc'),
  pendingCountdown: document.getElementById('pendingCountdown'),
  pendingError: document.getElementById('pendingError'),
  cancelPendingBtn: document.getElementById('cancelPendingBtn'),
  statusToast: document.getElementById('statusToast'),
  statusToastIcon: document.getElementById('statusToastIcon'),
  statusToastTitle: document.getElementById('statusToastTitle'),
  statusToastDesc: document.getElementById('statusToastDesc'),
  statusToastClose: document.getElementById('statusToastClose')
};

let statusPollTimer = null;
let pendingPollTimer = null;
let statusToastTimer = null;
let lastLoopStartPerf = 0;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function setSendButtonLabel(text) {
  if (el.sendBtnLabel) {
    el.sendBtnLabel.textContent = text;
  } else {
    el.sendBtn.textContent = text;
  }
}

function setFeedback(kind, text) {
  if (!kind) {
    el.feedbackBox.className = 'feedback hidden';
    el.feedbackBox.textContent = '';
    return;
  }
  el.feedbackBox.className = `feedback ${kind}`;
  el.feedbackBox.textContent = text;
}

function hideStatusToast() {
  if (statusToastTimer) {
    clearTimeout(statusToastTimer);
    statusToastTimer = null;
  }
  if (el.statusToast) {
    el.statusToast.classList.add('hidden');
  }
}

function showStatusToast(toastState, title, desc, { autoHideMs = 0 } = {}) {
  if (!el.statusToast) return;
  if (statusToastTimer) {
    clearTimeout(statusToastTimer);
    statusToastTimer = null;
  }

  el.statusToast.dataset.state = toastState || 'loading';
  if (el.statusToastTitle) el.statusToastTitle.textContent = title || '';
  if (el.statusToastDesc) el.statusToastDesc.textContent = desc || '';

  if (el.statusToastIcon) {
    if (toastState === 'success') {
      el.statusToastIcon.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (toastState === 'error') {
      el.statusToastIcon.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    } else {
      el.statusToastIcon.innerHTML = '<span class="status-toast-spinner"></span>';
    }
  }

  el.statusToast.classList.remove('hidden');

  if (autoHideMs > 0) {
    statusToastTimer = setTimeout(() => {
      hideStatusToast();
    }, autoHideMs);
  }
}

function formatRetryWait(seconds) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const rounded = Math.ceil(sec);
  return `${rounded}s`;
}

function formatApiError(err, fallback) {
  const wait = formatRetryWait(err?.retryAfter);
  if (err?.status === 429) {
    if (err.code === 'IP_BANNED') {
      return wait
        ? `Acesso temporariamente bloqueado por excesso de tentativas. Aguarde ${wait} antes de tentar novamente.`
        : 'Acesso temporariamente bloqueado por excesso de tentativas. Aguarde alguns instantes.';
    }
    return wait
      ? `Muitas requisições seguidas. Aguarde ${wait} e tente novamente.`
      : (err.message || 'Muitas requisições seguidas. Aguarde alguns segundos e tente novamente.');
  }
  if (err?.status === 503 || err?.code === 'QUEUE_FULL') {
    return wait
      ? `Muitas figurinhas sendo geradas agora. Tente novamente em ${wait}.`
      : (err.message || 'Muitas figurinhas sendo geradas agora. Tente novamente em instantes.');
  }
  return err?.message || fallback;
}

function updateStageBadges() {
  if (el.stageFileBadge) {
    if (!state.visualFile) {
      el.stageFileBadge.textContent = 'Sem mídia';
    } else {
      el.stageFileBadge.textContent = state.visualKind === 'video' ? 'Vídeo' : 'Imagem ou GIF';
    }
  }
  if (el.stageDurationBadge) {
    el.stageDurationBadge.textContent = `Duração ${state.duration.toFixed(1)}s`;
  }
  if (el.stageAudioBadge) {
    if (state.audioSource === 'upload') {
      el.stageAudioBadge.textContent = state.audioFile ? 'Áudio separado' : 'Escolha um áudio';
    } else {
      el.stageAudioBadge.textContent = 'Som do vídeo';
    }
  }
}

/* Landing Interactive Stage Demo */
function renderDemoPlayIcon(isPlaying) {
  if (!el.demoPlayIcon) return;
  el.demoPlayIcon.innerHTML = isPlaying
    ? '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>'
    : '<polygon points="6 4 20 12 6 20 6 4"/>';
}

function stopLandingDemo() {
  if (state.demoRafId) {
    cancelAnimationFrame(state.demoRafId);
    state.demoRafId = null;
  }
  if (el.demoWaveform) el.demoWaveform.classList.remove('playing');
  if (el.demoPlayBtn) el.demoPlayBtn.setAttribute('aria-pressed', 'false');
  renderDemoPlayIcon(false);
}

function tickLandingDemo(now) {
  if (!state.demoPlaying || el.landingView.classList.contains('hidden')) {
    state.demoRafId = null;
    return;
  }
  const durationSec = 5.0;
  const elapsed = ((now - state.demoStartPerf) / 1000) % durationSec;
  const pct = (elapsed / durationSec) * 100;
  if (el.demoProgressBar) el.demoProgressBar.style.width = `${pct.toFixed(1)}%`;
  if (el.demoClock) el.demoClock.textContent = `${elapsed.toFixed(1)}s / ${durationSec.toFixed(1)}s`;
  state.demoRafId = requestAnimationFrame(tickLandingDemo);
}

function startLandingDemo() {
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) {
    state.demoPlaying = false;
    stopLandingDemo();
  requestAnimationFrame(() => {
    updateCropControlsVisibility();
    applyTransform();
  });
    if (el.demoProgressBar) el.demoProgressBar.style.width = '42%';
    if (el.demoClock) el.demoClock.textContent = '2.1s / 5.0s';
    return;
  }
  state.demoPlaying = true;
  state.demoStartPerf = performance.now();
  if (el.demoWaveform) el.demoWaveform.classList.add('playing');
  if (el.demoPlayBtn) el.demoPlayBtn.setAttribute('aria-pressed', 'true');
  renderDemoPlayIcon(true);
  if (state.demoRafId) cancelAnimationFrame(state.demoRafId);
  state.demoRafId = requestAnimationFrame(tickLandingDemo);
}

function normalizePhonePreview(raw) {
  const trimmed = String(raw || '').trim();
  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  const hasZeroZero = digits.startsWith('00');
  if (hasZeroZero) digits = digits.slice(2);
  if (!hasPlus && !hasZeroZero && digits.startsWith('0')) digits = digits.slice(1);
  if (!hasPlus && !hasZeroZero && (digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
    digits = `55${digits}`;
  }
  return digits;
}

function updatePhoneBadge() {
  const digits = normalizePhonePreview(el.regPhoneInput.value);
  if (!digits) {
    el.regNormalizedBadge.textContent = '55 + DDD + número';
    el.regNormalizedBadge.classList.remove('valid');
    return;
  }
  const valid =
    digits.length >= 10 &&
    digits.length <= 15 &&
    (!digits.startsWith('55') || digits.length === 12 || digits.length === 13);
  el.regNormalizedBadge.textContent = digits;
  el.regNormalizedBadge.classList.toggle('valid', valid);
}

function stopLoopPlayback() {
  state.playing = false;
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  el.previewVideo.pause();
  el.previewAudio.pause();
  el.playPauseBtn.textContent = 'Reproduzir';
  el.soundIndicator.classList.remove('playing');
}

function activeAudioReady() {
  if (state.audioSource === 'upload') {
    return Boolean(state.audioFile && state.audioUrl);
  }
  return state.visualKind === 'video' && state.visualHasAudio;
}

function updateAudioSourceUI() {
  const videoRadio = el.audioSourceRadios.find((r) => r.value === 'video');
  const uploadRadio = el.audioSourceRadios.find((r) => r.value === 'upload');

  if (state.visualKind === 'image') {
    videoRadio.disabled = true;
    state.audioSource = 'upload';
    uploadRadio.checked = true;
    el.audioSourceHint.textContent =
      'Imagens e GIFs não possuem áudio próprio; selecione um áudio separado.';
    el.audioSourceHint.classList.remove('hidden');
  } else {
    videoRadio.disabled = false;
    el.audioSourceHint.classList.add('hidden');
  }

  const isUpload = state.audioSource === 'upload';
  if (el.videoAudioInfo) {
    el.videoAudioInfo.classList.toggle('hidden', isUpload);
  }
  el.externalAudioBox.classList.toggle('hidden', !isUpload);
  el.audioStartCard.classList.toggle('hidden', !isUpload);
  el.visualStartCard.classList.toggle('hidden', state.visualKind === 'image');

  el.soundIndicator.classList.toggle('hidden', !state.visualFile || !activeAudioReady());
  updatePreviewMute();
  updateStageBadges();
}

function updatePreviewMute() {
  const muted = state.muted;
  el.muteBtn.textContent = muted ? 'Sem som' : 'Som ativo';
  if (state.audioSource === 'upload') {
    el.previewVideo.muted = true;
    el.previewAudio.muted = muted;
  } else {
    el.previewVideo.muted = muted;
    el.previewAudio.muted = true;
  }
}

function clampPercent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 50;
  return Math.max(0, Math.min(100, num));
}

function clampZoom(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.round(Math.max(0.5, Math.min(3.0, num)) * 100) / 100;
}

function computeMediaMetrics() {
  const frameSize = el.stickerFrame?.clientWidth || 260;
  const natW = state.mediaNaturalWidth || frameSize;
  const natH = state.mediaNaturalHeight || frameSize;
  const baseScale =
    state.fit === 'cover'
      ? Math.max(frameSize / natW, frameSize / natH)
      : Math.min(frameSize / natW, frameSize / natH);
  const effScale = baseScale * state.zoom;
  const rw = natW * effScale;
  const rh = natH * effScale;
  const overflowX = Math.max(0, rw - frameSize);
  const overflowY = Math.max(0, rh - frameSize);
  return { frameSize, natW, natH, rw, rh, overflowX, overflowY };
}

function applyTransform() {
  const { frameSize, rw, rh, overflowX, overflowY } = computeMediaMetrics();
  const left = overflowX > 0 ? -overflowX * (state.cropX / 100) : (frameSize - rw) / 2;
  const top = overflowY > 0 ? -overflowY * (state.cropY / 100) : (frameSize - rh) / 2;

  [el.previewVideo, el.previewImage].forEach((mediaEl) => {
    if (!mediaEl) return;
    mediaEl.style.width = `${rw.toFixed(2)}px`;
    mediaEl.style.height = `${rh.toFixed(2)}px`;
    mediaEl.style.left = `${left.toFixed(2)}px`;
    mediaEl.style.top = `${top.toFixed(2)}px`;
  });

  const canPan = Boolean(state.visualFile && (overflowX > 1 || overflowY > 1));
  el.stickerFrame.classList.toggle('can-pan', canPan);
  el.dragHint.classList.toggle('hidden', !canPan);
  return { overflowX, overflowY, canPan };
}

function updateZoomUI() {
  const pct = Math.round(state.zoom * 100);
  if (el.zoomRange) el.zoomRange.value = String(pct);
  if (el.zoomOut) el.zoomOut.textContent = `${pct}%`;
  if (el.zoomResetBtn) el.zoomResetBtn.disabled = pct === 100;
  if (el.zoomOutBtn) el.zoomOutBtn.disabled = pct <= 50;
  if (el.zoomInBtn) el.zoomInBtn.disabled = pct >= 300;
}

function setZoom(nextZoom) {
  state.zoom = clampZoom(nextZoom);
  updateZoomUI();
  updateCropControlsVisibility();
  applyTransform();
}

function applyCropPosition() {
  state.cropX = clampPercent(state.cropX);
  state.cropY = clampPercent(state.cropY);

  const rx = Math.round(state.cropX);
  const ry = Math.round(state.cropY);
  el.cropXRange.value = String(rx);
  el.cropYRange.value = String(ry);
  el.cropXOut.textContent = `${rx}%`;
  el.cropYOut.textContent = `${ry}%`;

  el.cropPresetBtns.forEach((btn) => {
    const bx = Number(btn.dataset.cropX);
    const by = Number(btn.dataset.cropY);
    btn.classList.toggle('active', rx === bx && ry === by);
  });

  applyTransform();
}

function updateCropControlsVisibility() {
  const hasMedia = Boolean(state.visualFile);
  const { overflowX, overflowY } = computeMediaMetrics();
  const showCrop = state.fit === 'cover' || state.zoom > 1;
  el.cropControlsBox.classList.toggle('hidden', !showCrop);
  el.stickerFrame.classList.toggle('has-media', hasMedia);

  const w = state.mediaNaturalWidth;
  const h = state.mediaNaturalHeight;
  if (w > 0 && h > 0) {
    el.cropXCard.classList.toggle('inactive-axis', overflowX <= 1);
    el.cropYCard.classList.toggle('inactive-axis', overflowY <= 1);
  } else {
    el.cropXCard.classList.remove('inactive-axis');
    el.cropYCard.classList.remove('inactive-axis');
  }
}

function updateClockDisplay(elapsedSec) {
  const dur = Math.max(0.5, state.duration);
  const clamped = Math.max(0, Math.min(dur, elapsedSec));
  const pct = (clamped / dur) * 100;
  el.loopProgress.style.width = `${pct.toFixed(1)}%`;
  el.loopClock.textContent = `${clamped.toFixed(1)}s / ${dur.toFixed(1)}s`;
}

function resetPreviewPositions() {
  if (state.visualKind === 'video' && Number.isFinite(el.previewVideo.duration)) {
    el.previewVideo.currentTime = Math.min(
      state.startTime,
      Math.max(0, el.previewVideo.duration - 0.1)
    );
  }
  if (state.audioSource === 'upload' && Number.isFinite(el.previewAudio.duration)) {
    el.previewAudio.currentTime = Math.min(
      state.audioStartTime,
      Math.max(0, el.previewAudio.duration - 0.1)
    );
  }
  lastLoopStartPerf = performance.now();
  updateClockDisplay(0);
}

function tickSyncLoop() {
  if (!state.playing) return;

  const clipDuration = state.duration;
  let elapsed = 0;

  if (state.audioSource === 'upload' && state.audioUrl) {
    const audioLen = Number.isFinite(el.previewAudio.duration) ? el.previewAudio.duration : clipDuration;
    const effectiveEnd = Math.min(audioLen, state.audioStartTime + clipDuration);
    elapsed = el.previewAudio.currentTime - state.audioStartTime;

    if (el.previewAudio.currentTime >= effectiveEnd - 0.03 || el.previewAudio.ended) {
      el.previewAudio.currentTime = state.audioStartTime;
      if (state.visualKind === 'video') {
        el.previewVideo.currentTime = state.startTime;
      }
      elapsed = 0;
    } else if (state.visualKind === 'video') {
      const targetVideoTime = state.startTime + Math.max(0, elapsed);
      const vidDur = Number.isFinite(el.previewVideo.duration) ? el.previewVideo.duration : targetVideoTime;
      if (vidDur > 0 && targetVideoTime < vidDur) {
        if (Math.abs(el.previewVideo.currentTime - targetVideoTime) > 0.16) {
          el.previewVideo.currentTime = targetVideoTime;
        }
      } else if (vidDur > 0 && el.previewVideo.currentTime >= vidDur - 0.05) {
        el.previewVideo.currentTime = state.startTime;
      }
    }
  } else if (state.visualKind === 'video') {
    const vidDur = Number.isFinite(el.previewVideo.duration) ? el.previewVideo.duration : clipDuration;
    const effectiveEnd = Math.min(vidDur, state.startTime + clipDuration);
    elapsed = el.previewVideo.currentTime - state.startTime;
    if (el.previewVideo.currentTime >= effectiveEnd - 0.03 || el.previewVideo.ended) {
      el.previewVideo.currentTime = state.startTime;
      elapsed = 0;
    }
  } else {
    const now = performance.now();
    elapsed = (now - lastLoopStartPerf) / 1000;
    if (elapsed >= clipDuration) {
      lastLoopStartPerf = now;
      elapsed = 0;
    }
  }

  updateClockDisplay(elapsed);
  state.rafId = requestAnimationFrame(tickSyncLoop);
}

async function startLoopPlayback() {
  if (!state.visualFile) return;
  stopLoopPlayback();
  resetPreviewPositions();
  updatePreviewMute();

  try {
    const playPromises = [];
    if (state.visualKind === 'video') {
      playPromises.push(el.previewVideo.play());
    }
    if (state.audioSource === 'upload' && state.audioUrl) {
      playPromises.push(el.previewAudio.play());
    }
    await Promise.all(playPromises);
    state.playing = true;
    el.playPauseBtn.textContent = 'Pausar';
    if (activeAudioReady() && !state.muted) {
      el.soundIndicator.classList.add('playing');
    }
    state.rafId = requestAnimationFrame(tickSyncLoop);
  } catch {
    setFeedback('info', 'Clique em "Reproduzir" para liberar o áudio do preview no navegador.');
  }
}

function handleVisualSelected(file) {
  if (!file) return;
  if (state.visualUrl) URL.revokeObjectURL(state.visualUrl);

  stopLoopPlayback();
  state.visualFile = file;
  state.visualUrl = URL.createObjectURL(file);
  state.mediaNaturalWidth = 0;
  state.mediaNaturalHeight = 0;
  state.zoom = 1;
  state.cropX = 50;
  state.cropY = 50;
  updateZoomUI();
  const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(file.name);
  state.visualKind = isVideo ? 'video' : 'image';

  el.visualEmpty.classList.add('hidden');
  el.visualSelected.classList.remove('hidden');
  el.visualFileName.textContent = file.name;
  el.visualFileDetails.textContent = `${formatBytes(file.size)} · ${isVideo ? 'Vídeo' : 'Imagem / GIF'}`;

  el.previewPlaceholder.classList.add('hidden');
  el.playPauseBtn.disabled = false;
  el.muteBtn.disabled = false;

  if (isVideo) {
    el.previewImage.classList.add('hidden');
    el.previewImage.removeAttribute('src');
    el.previewVideo.classList.remove('hidden');
    el.previewVideo.src = state.visualUrl;
    const syncVideoDimensions = () => {
      state.mediaNaturalWidth = el.previewVideo.videoWidth || state.mediaNaturalWidth || 0;
      state.mediaNaturalHeight = el.previewVideo.videoHeight || state.mediaNaturalHeight || 0;
      updateCropControlsVisibility();
      applyCropPosition();
    };
    el.previewVideo.onloadeddata = syncVideoDimensions;
    el.previewVideo.onloadedmetadata = () => {
      syncVideoDimensions();
      const total = Number.isFinite(el.previewVideo.duration) ? el.previewVideo.duration : 10;
      state.visualDuration = total;
      const maxStart = Math.max(0, Number((total - 0.5).toFixed(1)));
      el.startTimeRange.max = String(maxStart);
      if (state.startTime > maxStart) {
        state.startTime = 0;
        el.startTimeRange.value = '0';
        el.startTimeOut.textContent = '0.0 s';
      }
      startLoopPlayback();
    };
  } else {
    el.previewVideo.classList.add('hidden');
    el.previewVideo.removeAttribute('src');
    el.previewImage.classList.remove('hidden');
    el.previewImage.onload = () => {
      state.mediaNaturalWidth = el.previewImage.naturalWidth || 0;
      state.mediaNaturalHeight = el.previewImage.naturalHeight || 0;
      updateCropControlsVisibility();
      applyTransform();
    };
    el.previewImage.src = state.visualUrl;
    state.visualDuration = state.limits.maxDurationSec;
    state.startTime = 0;
    startLoopPlayback();
  }

  updateAudioSourceUI();
  updateCropControlsVisibility();
  applyCropPosition();
  updateStageBadges();
  setFeedback(null);
}

function handleAudioSelected(file) {
  if (!file) return;
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);

  state.audioFile = file;
  state.audioUrl = URL.createObjectURL(file);
  el.audioEmpty.classList.add('hidden');
  el.audioSelected.classList.remove('hidden');
  el.audioFileName.textContent = file.name;
  el.audioFileDetails.textContent = formatBytes(file.size);

  el.previewAudio.src = state.audioUrl;
  el.previewAudio.onloadedmetadata = () => {
    const total = Number.isFinite(el.previewAudio.duration) ? el.previewAudio.duration : 30;
    state.audioDuration = total;
    const maxStart = Math.max(0, Number((total - 0.5).toFixed(1)));
    el.audioStartRange.max = String(maxStart);
    if (state.audioStartTime > maxStart) {
      state.audioStartTime = 0;
      el.audioStartRange.value = '0';
      el.audioStartOut.textContent = '0.0 s';
    }
    if (state.visualFile) startLoopPlayback();
  };

  updateAudioSourceUI();
  updateStageBadges();
  setFeedback(null);
}

function setupDropzone(dropzoneEl, inputEl, onFile) {
  if (!dropzoneEl || !inputEl) return;

  inputEl.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) onFile(file);
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    dropzoneEl.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzoneEl.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    dropzoneEl.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzoneEl.classList.remove('dragover');
    });
  });

  dropzoneEl.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
}

function updateStatusPill(status) {
  state.whatsapp = status || { phase: 'connecting', connected: false };
  el.waStatusBadge.dataset.phase = state.whatsapp.phase || 'connecting';

  if (state.whatsapp.connected) {
    el.statusText.textContent = 'WhatsApp online';
  } else if (state.whatsapp.phase === 'qr' || state.whatsapp.phase === 'qr_expired') {
    el.statusText.textContent = 'Serviço indisponível';
  } else {
    el.statusText.textContent = 'Conectando...';
  }
}

function updatePlansUI() {
  const loggedIn = Boolean(state.account);
  if (el.openPlansBtn) {
    el.openPlansBtn.classList.toggle('hidden', loggedIn);
  }
  if (el.planBadgeBtn) {
    el.planBadgeBtn.classList.toggle('hidden', !loggedIn);
  }

  if (!loggedIn) {
    if (el.quotaUpgradeBanner) {
      el.quotaUpgradeBanner.classList.add('hidden');
    }
    if (el.plansCurrentNote) {
      el.plansCurrentNote.textContent = `Comece no Plano Grátis com ${state.limits.defaultDailyLimit} figurinhas por dia. O Plano Pro chega em breve.`;
    }
    return;
  }

  const { used, limit, remaining } = state.account.quota;
  const isPro = limit > state.limits.defaultDailyLimit;
  const planName = isPro ? 'Plano Pro' : 'Plano Grátis';

  if (el.planBadgeBtn) {
    el.planBadgeBtn.textContent = planName;
    el.planBadgeBtn.dataset.plan = isPro ? 'pro' : 'free';
  }
  if (el.quotaUpgradeBanner) {
    el.quotaUpgradeBanner.classList.toggle('hidden', remaining > 0);
  }
  if (el.plansCurrentNote) {
    el.plansCurrentNote.textContent = `Você está no ${planName} (${used}/${limit} hoje). Planos pagos com mais figurinhas chegam em breve.`;
  }
}

function updateAccountUI(account) {
  state.account = account || null;
  const loggedIn = Boolean(state.account);

  el.landingView.classList.toggle('hidden', loggedIn);
  el.studioView.classList.toggle('hidden', !loggedIn);
  el.openLoginBtn.classList.toggle('hidden', loggedIn);
  el.openRegisterBtn.classList.toggle('hidden', loggedIn);
  el.accountPill.classList.toggle('hidden', !loggedIn);
  el.quotaPill.classList.toggle('hidden', !loggedIn);
  el.authGateCard.classList.toggle('hidden', loggedIn);
  el.destinationCard.classList.toggle('hidden', !loggedIn);
  updatePlansUI();

  if (!loggedIn) {
    if (state.playing) {
      stopLoopPlayback();
    }
    if (state.demoPlaying && !state.demoRafId) {
      startLandingDemo();
    }
    setSendButtonLabel('Enviar figurinha');
    el.sendBtn.disabled = false;
    return;
  }

  stopLandingDemo();
  requestAnimationFrame(() => {
    updateCropControlsVisibility();
    applyTransform();
  });

  const { used, limit, remaining } = state.account.quota;
  el.accountLabel.textContent = state.account.name;
  el.quotaPill.textContent = `${used}/${limit} hoje`;
  el.quotaPill.classList.toggle('exhausted', remaining <= 0);

  el.lockedDestPhone.textContent = state.account.formattedPhone;
  el.lockedDestName.textContent = `${state.account.name} · envio direto para o seu WhatsApp`;
  el.destQuotaBadge.textContent = `${used}/${limit} hoje`;
  el.destQuotaBadge.classList.toggle('exhausted', remaining <= 0);

  if (remaining <= 0) {
    setSendButtonLabel('Limite de hoje atingido');
    el.sendBtn.disabled = true;
  } else {
    setSendButtonLabel(`Enviar figurinha (${remaining} restante${remaining === 1 ? '' : 's'})`);
    el.sendBtn.disabled = false;
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After');
    const parsedHeader = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
    const retryAfter = Number.isFinite(parsedHeader)
      ? parsedHeader
      : (Number.isFinite(Number(data.retryAfterSec))
        ? Number(data.retryAfterSec)
        : (Number.isFinite(Number(data.retryAfter)) ? Number(data.retryAfter) : null));
    const err = new Error(data.error || `Erro HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code;
    err.retryAfter = retryAfter;
    throw err;
  }
  return data;
}

async function loadPublicConfig() {
  try {
    const cfg = await fetchJson('/api/config');
    state.limits = {
      minDurationSec: cfg.minDurationSec,
      maxDurationSec: cfg.maxDurationSec,
      defaultDurationSec: cfg.defaultDurationSec,
      maxUploadMb: cfg.maxUploadMb,
      defaultDailyLimit: cfg.defaultDailyLimit
    };
    el.durationRange.min = String(cfg.minDurationSec);
    el.durationRange.max = String(cfg.maxDurationSec);
    if (el.maxUploadLabel) {
      el.maxUploadLabel.textContent = String(cfg.maxUploadMb);
    }
    if (el.defaultLimitLabel) {
      el.defaultLimitLabel.textContent = String(cfg.defaultDailyLimit);
    }
    if (el.landingDailyLimit) {
      el.landingDailyLimit.textContent = String(cfg.defaultDailyLimit);
    }
    updatePlansUI();
  } catch {
    // keep defaults
  }
}

async function refreshSessionAndStatus() {
  try {
    const me = await fetchJson('/api/auth/me');
    updateStatusPill(me.whatsapp);
    updateAccountUI(me.authenticated ? me.account : null);
  } catch {
    // ignore transient poll error
  }
}

function setAuthTab(tab) {
  state.authTab = tab;
  state.formLoadedAt = Date.now();
  el.tabLoginBtn.classList.toggle('active', tab === 'login');
  el.tabRegisterBtn.classList.toggle('active', tab === 'register');
  el.tabLoginBtn.setAttribute('aria-selected', String(tab === 'login'));
  el.tabRegisterBtn.setAttribute('aria-selected', String(tab === 'register'));
  el.loginForm.classList.toggle('hidden', tab !== 'login');
  el.registerForm.classList.toggle('hidden', tab !== 'register');
  el.pendingBox.classList.add('hidden');
  el.authTabs.classList.remove('hidden');
  el.loginError.classList.add('hidden');
  el.regError.classList.add('hidden');
}

function showPendingView(pending) {
  el.authTabs.classList.add('hidden');
  el.loginForm.classList.add('hidden');
  el.registerForm.classList.add('hidden');
  el.pendingBox.classList.remove('hidden');
  el.pendingPhoneText.textContent = pending.formattedPhone || '';
  el.pendingError.classList.add('hidden');
}

function savePendingToStorage(pendingData) {
  state.pendingReg = pendingData;
  try {
    if (pendingData) {
      sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pendingData));
    } else {
      sessionStorage.removeItem(PENDING_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function stopPendingPolling() {
  if (pendingPollTimer) {
    clearInterval(pendingPollTimer);
    pendingPollTimer = null;
  }
}

function formatRemainingTime(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

async function pollPendingOnce() {
  if (!state.pendingReg) {
    stopPendingPolling();
    return;
  }

  const { pendingId, claimToken, expiresAt } = state.pendingReg;
  el.pendingCountdown.textContent = `Tempo restante: ${formatRemainingTime((expiresAt || Date.now()) - Date.now())}`;

  try {
    const res = await fetchJson(
      `/api/accounts/register-status/${encodeURIComponent(pendingId)}?token=${encodeURIComponent(claimToken)}`
    );
    const pending = res.pending;
    if (pending.expiresAt) {
      state.pendingReg.expiresAt = pending.expiresAt;
    }

    if (pending.status === 'verified') {
      stopPendingPolling();
      el.pendingStatusTitle.textContent = 'WhatsApp confirmado!';
      el.pendingStatusDesc.textContent = 'Entrando na sua conta verificada...';
      const claimed = await fetchJson('/api/accounts/register-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingId, claimToken })
      });
      savePendingToStorage(null);
      updateAccountUI(claimed.account);
      closeAuthModal();
      setFeedback(
        'ok',
        `Conta de ${claimed.account.name} confirmada! Agora você pode gerar até ${claimed.account.effectiveDailyLimit} figurinhas por dia.`
      );
      return;
    }

    if (pending.status === 'rejected') {
      stopPendingPolling();
      el.pendingStatusTitle.textContent = 'Confirmação recusada no WhatsApp';
      el.pendingStatusDesc.textContent =
        'O dono do número recusou a confirmação. Nenhuma conta foi criada.';
      el.pendingError.textContent = 'Este número ficou protegido contra novos cadastros por 30 minutos.';
      el.pendingError.classList.remove('hidden');
      savePendingToStorage(null);
      return;
    }

    if (pending.status === 'expired') {
      stopPendingPolling();
      el.pendingStatusTitle.textContent = 'Tempo expirado';
      el.pendingStatusDesc.textContent = 'A confirmação não foi respondida a tempo.';
      el.pendingError.textContent = 'Volte e envie uma nova confirmação quando estiver com o celular em mãos.';
      el.pendingError.classList.remove('hidden');
      savePendingToStorage(null);
      return;
    }

    el.pendingStatusTitle.textContent = 'Aguardando resposta no WhatsApp...';
    el.pendingStatusDesc.textContent =
      'Abra a conversa no WhatsApp e responda SIM para confirmar (ou NAO para cancelar).';
  } catch (err) {
    if (err.status === 404 || err.status === 403) {
      stopPendingPolling();
      savePendingToStorage(null);
      setAuthTab('register');
    } else {
      el.pendingError.textContent = formatApiError(err, 'Erro ao verificar confirmação.');
      el.pendingError.classList.remove('hidden');
    }
  }
}

function startPendingPolling(pendingData) {
  savePendingToStorage(pendingData);
  showPendingView(pendingData);
  stopPendingPolling();
  pollPendingOnce();
  pendingPollTimer = setInterval(pollPendingOnce, 2000);
}

function openAuthModal(tab = 'login') {
  state.formLoadedAt = Date.now();
  el.authModal.classList.remove('hidden');
  if (state.pendingReg) {
    startPendingPolling(state.pendingReg);
  } else {
    setAuthTab(tab);
  }
}

function closeAuthModal() {
  el.authModal.classList.add('hidden');
}

function openPlansModal() {
  if (!el.plansModal) return;
  updatePlansUI();
  el.plansModal.classList.remove('hidden');
}

function closePlansModal() {
  if (!el.plansModal) return;
  el.plansModal.classList.add('hidden');
}

function startPolling() {
  if (statusPollTimer) clearInterval(statusPollTimer);
  refreshSessionAndStatus();
  statusPollTimer = setInterval(refreshSessionAndStatus, 5000);
}

async function handleSend() {
  if (!state.account) {
    openAuthModal('login');
    setFeedback('info', 'Entre ou crie uma conta verificada no WhatsApp antes de gerar a figurinha.');
    return;
  }
  if (state.account.quota.remaining <= 0) {
    setFeedback(
      'err',
      'Você já usou todas as suas figurinhas de hoje. Volte amanhã ou conheça o plano Pro.'
    );
    return;
  }
  if (!state.visualFile) {
    setFeedback('err', 'Escolha primeiro um vídeo, GIF ou imagem.');
    return;
  }
  if (state.audioSource === 'upload' && !state.audioFile) {
    setFeedback('err', 'Escolha o arquivo de áudio para colocar na figurinha.');
    return;
  }

  const formData = new FormData();
  formData.append('visual', state.visualFile);
  if (state.audioSource === 'upload' && state.audioFile) {
    formData.append('audio', state.audioFile);
  }
  formData.append('audioSource', state.audioSource);
  formData.append('startTime', String(state.startTime));
  formData.append('duration', String(state.duration));
  formData.append('audioStartTime', String(state.audioStartTime));
  formData.append('fit', state.fit);
  formData.append('zoom', state.zoom.toFixed(2));
  formData.append('cropX', String(Math.round(state.cropX)));
  formData.append('cropY', String(Math.round(state.cropY)));
  formData.append('packName', el.packNameInput.value.trim());
  formData.append('packAuthor', el.packAuthorInput.value.trim());

  el.sendBtn.disabled = true;
  setSendButtonLabel('Gerando figurinha...');
  setFeedback('info', 'Gerando figurinha e enviando para o seu WhatsApp...');
  showStatusToast('loading', 'Preparando...', 'Gerando sua figurinha com áudio...');

  try {
    const res = await fetchJson('/api/send-audio-sticker', {
      method: 'POST',
      body: formData
    });
    if (res.account) {
      updateAccountUI(res.account);
    } else {
      refreshSessionAndStatus();
    }
    setFeedback(
      'ok',
      'Figurinha enviada no seu WhatsApp! Abra no celular para ouvir o áudio.'
    );
    showStatusToast('success', 'Concluído!', 'Figurinha enviada no seu WhatsApp.', { autoHideMs: 5000 });
  } catch (err) {
    if (err.status === 401) {
      updateAccountUI(null);
      openAuthModal('login');
    } else {
      refreshSessionAndStatus();
    }
    const friendlyErr = formatApiError(err, 'Erro ao gerar ou enviar a figurinha.');
    setFeedback('err', friendlyErr);
    showStatusToast('error', 'Ops, algo deu errado', friendlyErr, { autoHideMs: 6000 });
  } finally {
    const exhausted = Boolean(state.account && state.account.quota.remaining <= 0);
    el.sendBtn.disabled = exhausted;
    if (exhausted) {
      setSendButtonLabel('Limite de hoje atingido');
    } else if (state.account) {
      const rem = state.account.quota.remaining;
      setSendButtonLabel(`Enviar figurinha (${rem} restante${rem === 1 ? '' : 's'})`);
    } else {
      setSendButtonLabel('Enviar figurinha');
    }
  }
}

function bindEvents() {
  setupDropzone(el.visualDropzone, el.visualInput, handleVisualSelected);
  setupDropzone(el.audioDropzone || el.externalAudioBox, el.audioInput, handleAudioSelected);

  if (el.demoPlayBtn) {
    el.demoPlayBtn.addEventListener('click', () => {
      if (state.demoPlaying) {
        state.demoPlaying = false;
        stopLandingDemo();
  requestAnimationFrame(() => {
    updateCropControlsVisibility();
    applyTransform();
  });
      } else {
        startLandingDemo();
      }
    });
  }

  el.audioSourceRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      state.audioSource = radio.value;
      updateAudioSourceUI();
      if (state.visualFile) startLoopPlayback();
    });
  });

  el.fitRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      state.fit = radio.value;
      el.stickerFrame.classList.toggle('fit-cover', state.fit === 'cover');
      el.stickerFrame.classList.toggle('fit-contain', state.fit === 'contain');
      updateCropControlsVisibility();
      applyCropPosition();
    });
  });

  if (el.zoomRange) {
    el.zoomRange.addEventListener('input', () => {
      const pct = Number.parseFloat(el.zoomRange.value) || 100;
      setZoom(pct / 100);
    });
  }

  if (el.zoomOutBtn) {
    el.zoomOutBtn.addEventListener('click', () => {
      setZoom(state.zoom - 0.1);
    });
  }

  if (el.zoomInBtn) {
    el.zoomInBtn.addEventListener('click', () => {
      setZoom(state.zoom + 0.1);
    });
  }

  if (el.zoomResetBtn) {
    el.zoomResetBtn.addEventListener('click', () => {
      state.cropX = 50;
      state.cropY = 50;
      setZoom(1);
      applyCropPosition();
    });
  }

  if (el.statusToastClose) {
    el.statusToastClose.addEventListener('click', hideStatusToast);
  }

  window.addEventListener('resize', () => {
    if (state.visualFile) {
      applyTransform();
    }
  });

  el.cropPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cropX = Number(btn.dataset.cropX);
      state.cropY = Number(btn.dataset.cropY);
      applyCropPosition();
    });
  });

  el.cropXRange.addEventListener('input', () => {
    state.cropX = Number.parseFloat(el.cropXRange.value);
    applyCropPosition();
  });

  el.cropYRange.addEventListener('input', () => {
    state.cropY = Number.parseFloat(el.cropYRange.value);
    applyCropPosition();
  });

  const activePointers = new Map();
  let dragSession = null;
  let pinchSession = null;

  const pointerDistance = () => {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  };

  el.stickerFrame.addEventListener('pointerdown', (e) => {
    if (!state.visualFile) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

    const natW = el.previewVideo.videoWidth || el.previewImage.naturalWidth || state.mediaNaturalWidth;
    const natH = el.previewVideo.videoHeight || el.previewImage.naturalHeight || state.mediaNaturalHeight;
    if (natW > 0 && natH > 0) {
      state.mediaNaturalWidth = natW;
      state.mediaNaturalHeight = natH;
    }

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      dragSession = null;
      el.stickerFrame.classList.remove('dragging');
      pinchSession = {
        startDist: pointerDistance(),
        startZoom: state.zoom
      };
      if (el.stickerFrame.setPointerCapture) {
        try { el.stickerFrame.setPointerCapture(e.pointerId); } catch {}
      }
      return;
    }

    if (activePointers.size === 1) {
      const { overflowX, overflowY } = computeMediaMetrics();
      if (overflowX <= 1 && overflowY <= 1) return;

      dragSession = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCropX: state.cropX,
        startCropY: state.cropY,
        overflowX,
        overflowY
      };
      el.stickerFrame.classList.add('dragging');
      if (el.stickerFrame.setPointerCapture) {
        try { el.stickerFrame.setPointerCapture(e.pointerId); } catch {}
      }
    }
  });

  el.stickerFrame.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointers.size === 2 && pinchSession) {
      const dist = pointerDistance();
      if (pinchSession.startDist > 0 && dist > 0) {
        setZoom(pinchSession.startZoom * (dist / pinchSession.startDist));
      }
      return;
    }

    if (!dragSession || e.pointerId !== dragSession.pointerId) return;
    const dx = e.clientX - dragSession.startClientX;
    const dy = e.clientY - dragSession.startClientY;
    if (dragSession.overflowX > 1) {
      state.cropX = dragSession.startCropX - (dx / dragSession.overflowX) * 100;
    }
    if (dragSession.overflowY > 1) {
      state.cropY = dragSession.startCropY - (dy / dragSession.overflowY) * 100;
    }
    applyCropPosition();
  });

  const endPointer = (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) {
      pinchSession = null;
    }
    if (dragSession && e.pointerId === dragSession.pointerId) {
      dragSession = null;
      el.stickerFrame.classList.remove('dragging');
    }
  };
  el.stickerFrame.addEventListener('pointerup', endPointer);
  el.stickerFrame.addEventListener('pointercancel', endPointer);

  el.stickerFrame.addEventListener(
    'wheel',
    (e) => {
      if (!state.visualFile) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom(state.zoom + delta);
    },
    { passive: false }
  );

  el.startTimeRange.addEventListener('input', () => {
    state.startTime = Number.parseFloat(el.startTimeRange.value) || 0;
    el.startTimeOut.textContent = `${state.startTime.toFixed(1)} s`;
    if (state.visualFile) resetPreviewPositions();
  });

  el.durationRange.addEventListener('input', () => {
    state.duration = Number.parseFloat(el.durationRange.value) || 5;
    el.durationOut.textContent = `${state.duration.toFixed(1)} s`;
    updateClockDisplay(0);
    updateStageBadges();
    if (state.visualFile) resetPreviewPositions();
  });

  el.audioStartRange.addEventListener('input', () => {
    state.audioStartTime = Number.parseFloat(el.audioStartRange.value) || 0;
    el.audioStartOut.textContent = `${state.audioStartTime.toFixed(1)} s`;
    if (state.visualFile) resetPreviewPositions();
  });

  el.playPauseBtn.addEventListener('click', () => {
    if (state.playing) {
      stopLoopPlayback();
    } else {
      startLoopPlayback();
    }
  });

  el.muteBtn.addEventListener('click', () => {
    state.muted = !state.muted;
    updatePreviewMute();
    if (state.playing && activeAudioReady() && !state.muted) {
      el.soundIndicator.classList.add('playing');
    } else {
      el.soundIndicator.classList.remove('playing');
    }
  });

  el.sendBtn.addEventListener('click', handleSend);

  el.openLoginBtn.addEventListener('click', () => openAuthModal('login'));
  el.openRegisterBtn.addEventListener('click', () => openAuthModal('register'));
  el.heroLoginBtn.addEventListener('click', () => openAuthModal('login'));
  el.heroRegisterBtn.addEventListener('click', () => openAuthModal('register'));
  el.openAuthInlineBtn.addEventListener('click', () => openAuthModal('register'));
  el.closeAuthBtn.addEventListener('click', closeAuthModal);
  el.authBackdrop.addEventListener('click', closeAuthModal);
  el.tabLoginBtn.addEventListener('click', () => setAuthTab('login'));
  el.tabRegisterBtn.addEventListener('click', () => setAuthTab('register'));
  el.regPhoneInput.addEventListener('input', updatePhoneBadge);

  if (el.openPlansBtn) el.openPlansBtn.addEventListener('click', openPlansModal);
  if (el.planBadgeBtn) el.planBadgeBtn.addEventListener('click', openPlansModal);
  if (el.openPlansFromQuotaBtn) el.openPlansFromQuotaBtn.addEventListener('click', openPlansModal);
  if (el.landingPlanProBtn) el.landingPlanProBtn.addEventListener('click', openPlansModal);
  if (el.landingPlanFreeBtn) {
    el.landingPlanFreeBtn.addEventListener('click', () => {
      if (state.account) {
        closePlansModal();
      } else {
        openAuthModal('register');
      }
    });
  }
  if (el.closePlansBtn) el.closePlansBtn.addEventListener('click', closePlansModal);
  if (el.plansBackdrop) el.plansBackdrop.addEventListener('click', closePlansModal);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!el.authModal.classList.contains('hidden')) {
      closeAuthModal();
    }
    if (el.plansModal && !el.plansModal.classList.contains('hidden')) {
      closePlansModal();
    }
  });

  el.logoutAccountBtn.addEventListener('click', async () => {
    await fetchJson('/api/accounts/logout', { method: 'POST' }).catch(() => {});
    updateAccountUI(null);
    setFeedback('info', 'Você saiu da conta.');
  });

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.loginError.classList.add('hidden');
    el.loginSubmitBtn.disabled = true;
    try {
      const res = await fetchJson('/api/accounts/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: el.loginPhoneInput.value.trim(),
          password: el.loginPasswordInput.value,
          website: el.loginWebsiteTrap ? el.loginWebsiteTrap.value : '',
          formLoadedAt: state.formLoadedAt
        })
      });
      el.loginPasswordInput.value = '';
      updateAccountUI(res.account);
      closeAuthModal();
      setFeedback('ok', `Bem-vindo(a), ${res.account.name}! Suas figurinhas serão enviadas para ${res.account.formattedPhone}.`);
    } catch (err) {
      el.loginError.textContent = formatApiError(err, 'Falha no login.');
      el.loginError.classList.remove('hidden');
    } finally {
      el.loginSubmitBtn.disabled = false;
    }
  });

  el.registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.regError.classList.add('hidden');
    el.regSubmitBtn.disabled = true;
    el.regSubmitBtn.textContent = 'Enviando no WhatsApp...';
    try {
      const res = await fetchJson('/api/accounts/register-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: el.regNameInput.value.trim(),
          phone: el.regPhoneInput.value.trim(),
          password: el.regPasswordInput.value,
          website: el.regWebsiteTrap ? el.regWebsiteTrap.value : '',
          formLoadedAt: state.formLoadedAt
        })
      });
      el.regPasswordInput.value = '';
      startPendingPolling({
        pendingId: res.pending.id,
        claimToken: res.claimToken,
        formattedPhone: res.pending.formattedPhone,
        expiresAt: res.pending.expiresAt
      });
    } catch (err) {
      el.regError.textContent = formatApiError(err, 'Erro ao iniciar cadastro.');
      el.regError.classList.remove('hidden');
    } finally {
      el.regSubmitBtn.disabled = false;
      el.regSubmitBtn.textContent = 'Enviar confirmação no WhatsApp';
    }
  });

  el.cancelPendingBtn.addEventListener('click', () => {
    stopPendingPolling();
    savePendingToStorage(null);
    setAuthTab('register');
  });
}

async function init() {
  bindEvents();
  updatePhoneBadge();
  updateClockDisplay(0);
  updateZoomUI();
  updateCropControlsVisibility();
  applyCropPosition();
  updateStageBadges();
  updatePlansUI();
  startLandingDemo();

  try {
    const saved = sessionStorage.getItem(PENDING_STORAGE_KEY);
    if (saved) {
      state.pendingReg = JSON.parse(saved);
    }
  } catch {
    state.pendingReg = null;
  }

  await loadPublicConfig();
  startPolling();
}

init();
