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
  limits: {
    minDurationSec: 0.5,
    maxDurationSec: 10,
    defaultDurationSec: 5,
    maxUploadMb: 25
  },
  whatsapp: {
    phase: 'connecting',
    connected: false
  },
  qrModalOpen: false
};

const el = {
  openQrBtn: document.getElementById('openQrBtn'),
  statusText: document.getElementById('statusText'),
  maxUploadLabel: document.getElementById('maxUploadLabel'),
  visualDropzone: document.getElementById('visualDropzone'),
  visualInput: document.getElementById('visualInput'),
  visualEmpty: document.getElementById('visualEmpty'),
  visualSelected: document.getElementById('visualSelected'),
  visualFileName: document.getElementById('visualFileName'),
  visualFileDetails: document.getElementById('visualFileDetails'),
  audioSourceRadios: [...document.querySelectorAll('input[name="audioSource"]')],
  audioSourceHint: document.getElementById('audioSourceHint'),
  externalAudioBox: document.getElementById('externalAudioBox'),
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
  phoneInput: document.getElementById('phoneInput'),
  normalizedBadge: document.getElementById('normalizedBadge'),
  sendBtn: document.getElementById('sendBtn'),
  feedbackBox: document.getElementById('feedbackBox'),
  qrModal: document.getElementById('qrModal'),
  qrBackdrop: document.getElementById('qrBackdrop'),
  closeQrBtn: document.getElementById('closeQrBtn'),
  qrModalBody: document.getElementById('qrModalBody'),
  reconnectBtn: document.getElementById('reconnectBtn'),
  logoutWaBtn: document.getElementById('logoutWaBtn'),
  pinOverlay: document.getElementById('pinOverlay'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  pinError: document.getElementById('pinError')
};

let statusPollTimer = null;
let lastLoopStartPerf = 0;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function setFeedback(kind, htmlText) {
  if (!kind) {
    el.feedbackBox.className = 'feedback hidden';
    el.feedbackBox.textContent = '';
    return;
  }
  el.feedbackBox.className = `feedback ${kind}`;
  el.feedbackBox.textContent = htmlText;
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
  const digits = normalizePhonePreview(el.phoneInput.value);
  if (!digits) {
    el.normalizedBadge.textContent = '55 + DDD + número';
    el.normalizedBadge.classList.remove('valid');
    return;
  }
  const valid =
    digits.length >= 10 &&
    digits.length <= 15 &&
    (!digits.startsWith('55') || digits.length === 12 || digits.length === 13);
  el.normalizedBadge.textContent = digits;
  el.normalizedBadge.classList.toggle('valid', valid);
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
  el.externalAudioBox.classList.toggle('hidden', !isUpload);
  el.audioStartCard.classList.toggle('hidden', !isUpload);
  el.visualStartCard.classList.toggle('hidden', state.visualKind === 'image');

  el.soundIndicator.classList.toggle('hidden', !state.visualFile || !activeAudioReady());
  updatePreviewMute();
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

function applyCropPosition() {
  state.cropX = clampPercent(state.cropX);
  state.cropY = clampPercent(state.cropY);

  const pos = `${state.cropX.toFixed(1)}% ${state.cropY.toFixed(1)}%`;
  el.previewVideo.style.objectPosition = pos;
  el.previewImage.style.objectPosition = pos;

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
}

function updateCropControlsVisibility() {
  const isCover = state.fit === 'cover';
  const hasMedia = Boolean(state.visualFile);
  el.cropControlsBox.classList.toggle('hidden', !isCover);
  el.stickerFrame.classList.toggle('has-media', hasMedia);
  el.dragHint.classList.toggle('hidden', !(isCover && hasMedia));

  const w = state.mediaNaturalWidth;
  const h = state.mediaNaturalHeight;
  if (w > 0 && h > 0) {
    el.cropXCard.classList.toggle('inactive-axis', h >= w);
    el.cropYCard.classList.toggle('inactive-axis', w >= h);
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
    el.previewVideo.onloadedmetadata = () => {
      state.mediaNaturalWidth = el.previewVideo.videoWidth || 0;
      state.mediaNaturalHeight = el.previewVideo.videoHeight || 0;
      updateCropControlsVisibility();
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
    };
    el.previewImage.src = state.visualUrl;
    state.visualDuration = state.limits.maxDurationSec;
    state.startTime = 0;
    startLoopPlayback();
  }

  updateAudioSourceUI();
  updateCropControlsVisibility();
  applyCropPosition();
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
  setFeedback(null);
}

function setupDropzone(dropzoneEl, inputEl, onFile) {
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
  state.whatsapp = status;
  el.openQrBtn.dataset.phase = status.phase || 'connecting';

  if (status.connected) {
    const label = status.me?.name || status.me?.id?.split(':')[0] || 'Conectado';
    el.statusText.textContent = `WhatsApp conectado (${label})`;
  } else if (status.phase === 'qr') {
    el.statusText.textContent = 'Escanear QR Code';
  } else if (status.phase === 'qr_expired') {
    el.statusText.textContent = 'QR expirado — renovar';
  } else if (status.phase === 'replaced') {
    el.statusText.textContent = 'Sessão substituída (440)';
  } else {
    el.statusText.textContent = 'Conectando WhatsApp...';
  }
}

async function fetchJson(url, options = {}) {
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

async function refreshStatusAndQr() {
  try {
    const status = await fetchJson('/api/status');
    updateStatusPill(status);
    if (status.limits) {
      state.limits = status.limits;
      el.durationRange.min = String(status.limits.minDurationSec);
      el.durationRange.max = String(status.limits.maxDurationSec);
      el.maxUploadLabel.textContent = String(status.limits.maxUploadMb);
    }

    if (state.qrModalOpen) {
      const qr = await fetchJson('/api/qr?format=json');
      renderQrModalContent(qr);
    }
  } catch (err) {
    if (err.status === 401) {
      showPinOverlay();
    }
  }
}

function renderQrModalContent(qr) {
  el.logoutWaBtn.classList.toggle('hidden', !qr.connected);

  if (qr.connected) {
    el.qrModalBody.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'modal-desc';
    p.textContent = `Conectado como ${qr.me?.name || qr.me?.id || 'aparelho vinculado'}. Você já pode gerar e enviar figurinhas com áudio.`;
    el.qrModalBody.appendChild(p);
    return;
  }

  if (qr.qrDataUrl) {
    el.qrModalBody.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'modal-desc';
    p.textContent = 'No WhatsApp do celular, vá em Aparelhos conectados > Conectar aparelho e aponte a câmera:';
    const box = document.createElement('div');
    box.className = 'qr-preview';
    const img = document.createElement('img');
    img.src = qr.qrDataUrl;
    img.alt = 'QR Code do WhatsApp';
    box.appendChild(img);
    el.qrModalBody.append(p, box);
    return;
  }

  el.qrModalBody.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'modal-desc';
  p.textContent =
    qr.phase === 'qr_expired'
      ? 'O QR Code expirou. Clique em "Gerar novo QR" abaixo.'
      : `Aguardando geração do QR Code (estado: ${qr.phase})...`;
  el.qrModalBody.appendChild(p);
}

function openQrModal() {
  state.qrModalOpen = true;
  el.qrModal.classList.remove('hidden');
  refreshStatusAndQr();
}

function closeQrModal() {
  state.qrModalOpen = false;
  el.qrModal.classList.add('hidden');
}

function showPinOverlay() {
  el.pinOverlay.classList.remove('hidden');
  el.pinInput.focus();
}

function hidePinOverlay() {
  el.pinOverlay.classList.add('hidden');
  el.pinError.classList.add('hidden');
}

function startPolling() {
  if (statusPollTimer) clearInterval(statusPollTimer);
  refreshStatusAndQr();
  statusPollTimer = setInterval(refreshStatusAndQr, 3500);
}

async function handleSend() {
  if (!state.visualFile) {
    setFeedback('err', 'Envie primeiro um vídeo, GIF ou imagem.');
    return;
  }
  if (state.audioSource === 'upload' && !state.audioFile) {
    setFeedback('err', 'Selecione o arquivo de áudio (MP3, WAV ou OGG) para combinar com a mídia.');
    return;
  }
  const normalized = normalizePhonePreview(el.phoneInput.value);
  if (!normalized || normalized.length < 10) {
    setFeedback('err', 'Informe um número de WhatsApp válido com DDD (ex: 43999999999).');
    el.phoneInput.focus();
    return;
  }

  const formData = new FormData();
  formData.append('visual', state.visualFile);
  if (state.audioSource === 'upload' && state.audioFile) {
    formData.append('audio', state.audioFile);
  }
  formData.append('phone', el.phoneInput.value.trim());
  formData.append('audioSource', state.audioSource);
  formData.append('startTime', String(state.startTime));
  formData.append('duration', String(state.duration));
  formData.append('audioStartTime', String(state.audioStartTime));
  formData.append('fit', state.fit);
  formData.append('cropX', String(Math.round(state.cropX)));
  formData.append('cropY', String(Math.round(state.cropY)));
  formData.append('packName', el.packNameInput.value.trim());
  formData.append('packAuthor', el.packAuthorInput.value.trim());

  el.sendBtn.disabled = true;
  el.sendBtn.textContent = 'Convertendo e enviando...';
  setFeedback('info', 'Convertendo WebP (< 500 KB) + OGG Opus sincronizado e enviando para o WhatsApp...');

  try {
    const res = await fetchJson('/api/send-audio-sticker', {
      method: 'POST',
      body: formData
    });
    const m = res.metrics;
    const kb = (m.webpBytes / 1024).toFixed(1);
    const oggKb = (m.oggBytes / 1024).toFixed(1);
    setFeedback(
      'ok',
      `Audio Sticker enviado para ${res.recipientPhone}! (${kb} KB WebP @ ${m.fps} fps q=${m.quality} · ${oggKb} KB OGG · ${m.durationMs} ms). Confira no app mobile.`
    );
  } catch (err) {
    if (err.status === 401) {
      showPinOverlay();
    }
    setFeedback('err', err.message || 'Erro ao gerar ou enviar a figurinha.');
  } finally {
    el.sendBtn.disabled = false;
    el.sendBtn.textContent = 'Gerar e Enviar';
  }
}

function bindEvents() {
  setupDropzone(el.visualDropzone, el.visualInput, handleVisualSelected);
  setupDropzone(el.externalAudioBox, el.audioInput, handleAudioSelected);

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

  let dragSession = null;
  el.stickerFrame.addEventListener('pointerdown', (e) => {
    if (state.fit !== 'cover' || !state.visualFile) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

    const rect = el.stickerFrame.getBoundingClientRect();
    const natW = state.mediaNaturalWidth || rect.width;
    const natH = state.mediaNaturalHeight || rect.height;
    const scale = Math.max(rect.width / natW, rect.height / natH);
    const overflowX = Math.max(0, natW * scale - rect.width);
    const overflowY = Math.max(0, natH * scale - rect.height);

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
      el.stickerFrame.setPointerCapture(e.pointerId);
    }
  });

  el.stickerFrame.addEventListener('pointermove', (e) => {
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

  const endDrag = (e) => {
    if (!dragSession || e.pointerId !== dragSession.pointerId) return;
    dragSession = null;
    el.stickerFrame.classList.remove('dragging');
  };
  el.stickerFrame.addEventListener('pointerup', endDrag);
  el.stickerFrame.addEventListener('pointercancel', endDrag);

  el.startTimeRange.addEventListener('input', () => {
    state.startTime = Number.parseFloat(el.startTimeRange.value) || 0;
    el.startTimeOut.textContent = `${state.startTime.toFixed(1)} s`;
    if (state.visualFile) resetPreviewPositions();
  });

  el.durationRange.addEventListener('input', () => {
    state.duration = Number.parseFloat(el.durationRange.value) || 5;
    el.durationOut.textContent = `${state.duration.toFixed(1)} s`;
    updateClockDisplay(0);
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

  el.phoneInput.addEventListener('input', updatePhoneBadge);
  el.sendBtn.addEventListener('click', handleSend);

  el.openQrBtn.addEventListener('click', openQrModal);
  el.closeQrBtn.addEventListener('click', closeQrModal);
  el.qrBackdrop.addEventListener('click', closeQrModal);

  el.reconnectBtn.addEventListener('click', async () => {
    el.reconnectBtn.disabled = true;
    try {
      await fetchJson('/api/whatsapp/reconnect', { method: 'POST' });
      await refreshStatusAndQr();
    } finally {
      el.reconnectBtn.disabled = false;
    }
  });

  el.logoutWaBtn.addEventListener('click', async () => {
    el.logoutWaBtn.disabled = true;
    try {
      await fetchJson('/api/whatsapp/logout', { method: 'POST' });
      await refreshStatusAndQr();
    } finally {
      el.logoutWaBtn.disabled = false;
    }
  });

  el.pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.pinError.classList.add('hidden');
    try {
      await fetchJson('/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: el.pinInput.value })
      });
      el.pinInput.value = '';
      hidePinOverlay();
      startPolling();
    } catch (err) {
      el.pinError.textContent = err.message || 'PIN inválido.';
      el.pinError.classList.remove('hidden');
    }
  });
}

async function init() {
  bindEvents();
  updatePhoneBadge();
  updateClockDisplay(0);
  updateCropControlsVisibility();
  applyCropPosition();

  try {
    const auth = await fetchJson('/api/auth/check');
    if (auth.pinRequired && !auth.authenticated) {
      showPinOverlay();
      return;
    }
  } catch {
    // fallback: start polling anyway
  }
  startPolling();
}

init();
