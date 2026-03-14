(function () {
  const cfg = window.APP_CONFIG || {};
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supportsSpeechRecognition = Boolean(Recognition);
  const supportsTTS = "speechSynthesis" in window;
  const supportsMediaRecorder = "MediaRecorder" in window;
  const VOICE_STORAGE_KEY = "morning_assistant_voice_uri";
  const isMobileBrowser = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");

  const STT_MONITOR_MS = Math.max(60, Number(cfg.SERVER_STT_MONITOR_MS) || 120);
  const STT_START_THRESHOLD = Number(cfg.SERVER_STT_START_THRESHOLD) || 0.03;
  const STT_END_THRESHOLD = Number(cfg.SERVER_STT_END_THRESHOLD) || 0.018;
  const STT_ARM_MS = Math.max(120, Number(cfg.SERVER_STT_ARM_MS) || 180);
  const STT_SILENCE_MS = Math.max(400, Number(cfg.SERVER_STT_SILENCE_MS) || 850);
  const STT_MAX_SEGMENT_MS = Math.max(3000, Number(cfg.SERVER_STT_MAX_SEGMENT_MS) || 9000);
  const STT_MIN_BLOB_BYTES = Math.max(800, Number(cfg.SERVER_STT_MIN_BLOB_BYTES) || 1800);
  const VOICE_READY_WAIT_MS = Math.max(300, Number(cfg.VOICE_READY_WAIT_MS) || 1500);
  const TTS_EVENT_TIMEOUT_MS = Math.max(700, Number(cfg.TTS_EVENT_TIMEOUT_MS) || 2000);
  const IDLE_FOLLOWUP_ENABLED = cfg.IDLE_FOLLOWUP_ENABLED !== false;
  const IDLE_FOLLOWUP_MS = Math.max(3000, Number(cfg.IDLE_FOLLOWUP_MS) || 10000);
  const IDLE_FOLLOWUP_USE_AI = cfg.IDLE_FOLLOWUP_USE_AI !== false;
  const IDLE_FOLLOWUP_TEXT = String(cfg.IDLE_FOLLOWUP_TEXT || "回我：你現在有沒有坐起來？").trim();
  const IDLE_FOLLOWUP_PROMPT = String(
    cfg.IDLE_FOLLOWUP_PROMPT
    || "系統提醒：使用者已 10 秒沒有回覆。請用 1 到 2 句嚴厲、直接的中文追問，要求他立刻回報進度。"
  ).trim();
  const IDLE_FOLLOWUP_MAX = Math.max(0, Number(cfg.IDLE_FOLLOWUP_MAX) || 0);
  const STT_HALLUCINATION_PHRASES = Array.isArray(cfg.STT_HALLUCINATION_PHRASES)
    ? cfg.STT_HALLUCINATION_PHRASES
    : ["謝謝觀看", "谢谢观看", "感謝觀看", "感谢观看", "thanks for watching", "thank you for watching", "字幕由"];

  const state = {
    active: false,
    listening: false,
    waitingAI: false,
    speaking: false,
    processingStt: false,
    history: [],
    sttMode: resolveSttMode(),
    recognition: null,
    preferredVoice: null,
    availableVoices: [],
    micStream: null,
    audioCtx: null,
    analyser: null,
    vadTimer: null,
    vadMonitorBusy: false,
    isRecordingSegment: false,
    mediaRecorder: null,
    recordChunks: [],
    recordMimeType: "",
    discardSegment: false,
    vadArmedMs: 0,
    vadSilenceMs: 0,
    segmentStartedAt: 0,
    autoStartScheduled: false,
    idleFollowUpTimer: null,
    idleFollowUpRunning: false,
    idleFollowUpCount: 0
  };

  const el = {
    startBtn: document.getElementById("startBtn"),
    stopBtn: document.getElementById("stopBtn"),
    statusText: document.getElementById("statusText"),
    fallbackHint: document.getElementById("fallbackHint"),
    textInput: document.getElementById("textInput"),
    focusInputBtn: document.getElementById("focusInputBtn"),
    sendBtn: document.getElementById("sendBtn"),
    voiceSelect: document.getElementById("voiceSelect"),
    previewVoiceBtn: document.getElementById("previewVoiceBtn"),
    refreshVoiceBtn: document.getElementById("refreshVoiceBtn"),
    voiceInfo: document.getElementById("voiceInfo")
  };

  function resolveSttMode() {
    const mode = String(cfg.STT_MODE || "auto").toLowerCase();
    if (mode === "server") return "server";
    if (mode === "browser") return supportsSpeechRecognition ? "browser" : "server";
    if (isMobileBrowser && cfg.MOBILE_FORCE_SERVER_STT !== false) return "server";
    return supportsSpeechRecognition ? "browser" : "server";
  }

  function setStatus(text, level) {
    if (!el.statusText) return;
    el.statusText.textContent = text;
    el.statusText.classList.remove("warn", "error");
    if (level === "warn") el.statusText.classList.add("warn");
    if (level === "error") el.statusText.classList.add("error");
  }

  function setButtons() {
    if (!el.startBtn || !el.stopBtn) return;
    el.startBtn.disabled = state.active;
    el.stopBtn.disabled = !state.active;
  }

  function clearIdleFollowUpTimer() {
    if (state.idleFollowUpTimer) {
      window.clearTimeout(state.idleFollowUpTimer);
      state.idleFollowUpTimer = null;
    }
  }

  function scheduleIdleFollowUpTimer() {
    clearIdleFollowUpTimer();
    if (!IDLE_FOLLOWUP_ENABLED) return;
    if (!state.active || state.waitingAI || state.speaking || state.processingStt) return;
    if (IDLE_FOLLOWUP_MAX > 0 && state.idleFollowUpCount >= IDLE_FOLLOWUP_MAX) return;

    state.idleFollowUpTimer = window.setTimeout(() => {
      triggerIdleFollowUp().catch(() => {
        setStatus("自動追問啟動失敗。", "warn");
      });
    }, IDLE_FOLLOWUP_MS);
  }

  async function triggerIdleFollowUp() {
    if (!IDLE_FOLLOWUP_ENABLED) return;
    if (!state.active || state.waitingAI || state.speaking || state.processingStt || state.idleFollowUpRunning) return;
    if (IDLE_FOLLOWUP_MAX > 0 && state.idleFollowUpCount >= IDLE_FOLLOWUP_MAX) return;

    clearIdleFollowUpTimer();
    state.idleFollowUpRunning = true;
    state.waitingAI = true;
    pauseListening();
    setStatus("10 秒沒有收到你的訊息，AI 催促中...");

    try {
      let reply = "";
      if (IDLE_FOLLOWUP_USE_AI) {
        reply = await askOllama([{ role: "user", content: IDLE_FOLLOWUP_PROMPT }]);
      } else {
        reply = IDLE_FOLLOWUP_TEXT;
      }

      if (!reply) {
        reply = IDLE_FOLLOWUP_TEXT || "回我：你現在有沒有坐起來？";
      }

      state.idleFollowUpCount += 1;
      await presentAssistantReply(reply);
    } catch (err) {
      const msg = err && err.message ? err.message : "未知錯誤";
      setStatus(`自動追問失敗：${msg}`, "warn");
    } finally {
      state.waitingAI = false;
      state.idleFollowUpRunning = false;
      if (state.active && !state.speaking && !state.processingStt) {
        resumeListening();
      }
    }
  }

  function focusTextInputForMobileDictation() {
    if (!el.textInput) return;
    el.textInput.focus();
    window.setTimeout(() => {
      el.textInput.focus();
    }, 80);
  }

  function wait(ms) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  async function warmupPreferredVoice() {
    if (!supportsTTS) return;

    const forcedName = String(cfg.TTS_VOICE_NAME || "").trim();
    refreshPreferredVoice();
    if (!forcedName || state.preferredVoice) return;

    const startAt = Date.now();
    while (!state.preferredVoice && Date.now() - startAt < VOICE_READY_WAIT_MS) {
      await wait(120);
      refreshPreferredVoice();
    }
  }

  function normalizeVoiceName(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[\s_-]+/g, "");
  }

  function isForcedVoice(voice) {
    const forcedName = String(cfg.TTS_VOICE_NAME || "").trim();
    if (!forcedName) return false;
    const target = normalizeVoiceName(forcedName);
    const name = normalizeVoiceName(voice && voice.name);
    const uri = normalizeVoiceName(voice && voice.voiceURI);
    return name === target || name.includes(target) || uri === target || uri.includes(target);
  }

  function getVoiceScore(voice) {
    const langPref = (cfg.TTS_LANG || "zh-TW").toLowerCase();
    const langRoot = langPref.split("-")[0];
    const keywords = Array.isArray(cfg.PREFERRED_VOICE_KEYWORDS)
      ? cfg.PREFERRED_VOICE_KEYWORDS.map((item) => String(item).toLowerCase())
      : [];

    let score = 0;
    const name = (voice.name || "").toLowerCase();
    const lang = (voice.lang || "").toLowerCase();

    if (lang === langPref) score += 60;
    else if (lang.startsWith(langRoot)) score += 45;
    else if (lang.startsWith("zh")) score += 35;

    if (voice.localService) score += 10;
    if (name.includes("siri")) score += 35;
    if (name.includes("natural") || name.includes("neural") || name.includes("enhanced")) score += 18;
    if (name.includes("google") || name.includes("microsoft")) score += 8;

    for (let i = 0; i < keywords.length; i += 1) {
      if (keywords[i] && name.includes(keywords[i])) {
        score += 24 - Math.min(i, 6);
      }
    }
    return score;
  }

  function pickPreferredVoice(voices) {
    if (!voices || !voices.length) return null;
    let bestVoice = voices[0];
    let bestScore = getVoiceScore(voices[0]);
    for (let i = 1; i < voices.length; i += 1) {
      const score = getVoiceScore(voices[i]);
      if (score > bestScore) {
        bestScore = score;
        bestVoice = voices[i];
      }
    }
    return bestVoice;
  }

  function getVoiceCandidates(voices) {
    if (!voices || !voices.length) return [];
    if (String(cfg.TTS_VOICE_NAME || "").trim()) {
      const forcedOnly = voices.filter((voice) => isForcedVoice(voice));
      return forcedOnly.slice().sort((a, b) => getVoiceScore(b) - getVoiceScore(a));
    }
    return voices.slice().sort((a, b) => getVoiceScore(b) - getVoiceScore(a));
  }

  function formatVoiceLabel(voice) {
    const name = voice.name || "Unknown";
    const lang = voice.lang || "unknown";
    const local = voice.localService ? "本機" : "雲端";
    return `${name} (${lang}, ${local})`;
  }

  function chooseVoiceFromCandidates(candidates) {
    if (!candidates.length) return null;

    const forcedName = String(cfg.TTS_VOICE_NAME || "").trim();
    if (forcedName) {
      const forced = candidates.find((voice) => isForcedVoice(voice));
      if (forced) return forced;
    }

    const savedVoiceUri = window.localStorage.getItem(VOICE_STORAGE_KEY);
    if (savedVoiceUri) {
      const saved = candidates.find((voice) => voice.voiceURI === savedVoiceUri);
      if (saved) return saved;
    }

    return pickPreferredVoice(candidates) || candidates[0];
  }

  function renderVoiceSelector(voices) {
    if (!el.voiceSelect) return;
    el.voiceSelect.innerHTML = "";

    if (!voices.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = String(cfg.TTS_VOICE_NAME || "").trim()
        ? `找不到 ${cfg.TTS_VOICE_NAME} 語音`
        : "找不到可用語音";
      el.voiceSelect.appendChild(option);
      el.voiceSelect.disabled = true;
      if (el.voiceInfo) {
        if (String(cfg.TTS_VOICE_NAME || "").trim()) {
          el.voiceInfo.textContent = `目前語音：未找到 ${cfg.TTS_VOICE_NAME}，請先在系統下載該語音`;
        } else {
          el.voiceInfo.textContent = "目前語音：系統預設（無可選語音）";
        }
      }
      state.preferredVoice = null;
      return;
    }

    el.voiceSelect.disabled = false;
    for (const voice of voices) {
      const option = document.createElement("option");
      option.value = voice.voiceURI;
      option.textContent = formatVoiceLabel(voice);
      el.voiceSelect.appendChild(option);
    }

    const selected = chooseVoiceFromCandidates(voices);
    state.preferredVoice = selected || voices[0];

    if (state.preferredVoice) {
      el.voiceSelect.value = state.preferredVoice.voiceURI;
      window.localStorage.setItem(VOICE_STORAGE_KEY, state.preferredVoice.voiceURI);
      if (el.voiceInfo) {
        el.voiceInfo.textContent = `目前語音：${formatVoiceLabel(state.preferredVoice)}`;
      }
    }
  }

  function refreshPreferredVoice() {
    if (!supportsTTS) return;
    const allVoices = window.speechSynthesis.getVoices();
    const candidates = getVoiceCandidates(allVoices);
    state.availableVoices = candidates;
    renderVoiceSelector(candidates);
  }

  function onVoiceSelectChange() {
    if (!el.voiceSelect || !state.availableVoices.length) return;
    const selected = state.availableVoices.find((voice) => voice.voiceURI === el.voiceSelect.value);
    if (!selected) return;
    state.preferredVoice = selected;
    window.localStorage.setItem(VOICE_STORAGE_KEY, selected.voiceURI);
    if (el.voiceInfo) {
      el.voiceInfo.textContent = `目前語音：${formatVoiceLabel(selected)}`;
    }
    setStatus("已切換語音，下一句會用新聲音。");
  }

  function onPreviewVoiceClick() {
    const sample = (cfg.VOICE_PREVIEW_TEXT || "這是目前語音。").trim();
    speak(sample);
  }

  function applySpeechModeHint() {
    if (state.sttMode === "server") {
      if (el.fallbackHint) {
        el.fallbackHint.textContent = "可直接說話，或在下方輸入文字。";
      }
      return;
    }

    if (!supportsSpeechRecognition) {
      setStatus("瀏覽器不支援語音辨識，將改用本機 STT。", "warn");
      if (el.fallbackHint) {
        el.fallbackHint.textContent = "瀏覽器語音辨識不可用，會嘗試本機 STT。";
      }
    }
  }

  function pushHistory(role, content) {
    state.history.push({ role, content });
    const max = Number(cfg.MAX_HISTORY_MESSAGES) || 8;
    if (state.history.length > max) {
      state.history = state.history.slice(state.history.length - max);
    }
  }

  function sanitizeSttText(text) {
    const raw = String(text || "");
    // 避免把純標記、字幕殘留等雜訊當成使用者發言
    const cleaned = raw
      .replace(/[\[\(].*?[\]\)]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return "";

    const normalized = cleaned
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
    for (const phrase of STT_HALLUCINATION_PHRASES) {
      const blocked = String(phrase || "")
        .toLowerCase()
        .replace(/[\s\p{P}\p{S}]+/gu, "");
      if (!blocked) continue;
      if (normalized === blocked) return "";
      if (normalized.length <= blocked.length + 2 && normalized.includes(blocked)) return "";
    }

    return cleaned;
  }

  async function ensureMicStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("mic-unsupported");
    }

    if (state.micStream) {
      const hasLiveTrack = state.micStream.getTracks().some((track) => track.readyState === "live");
      if (hasLiveTrack) return state.micStream;
    }

    state.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    return state.micStream;
  }

  function stopMicStream() {
    if (!state.micStream) return;
    state.micStream.getTracks().forEach((track) => track.stop());
    state.micStream = null;
  }

  async function ensureVadGraph() {
    if (state.analyser && state.audioCtx) return;

    const stream = await ensureMicStream();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error("audio-context-unsupported");

    state.audioCtx = new AudioCtx();
    if (state.audioCtx.state === "suspended") {
      await state.audioCtx.resume().catch(() => {
        // ignore
      });
    }

    const source = state.audioCtx.createMediaStreamSource(stream);
    const analyser = state.audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.15;
    source.connect(analyser);
    state.analyser = analyser;
  }

  function cleanupVadGraph() {
    if (state.vadTimer) {
      window.clearTimeout(state.vadTimer);
      state.vadTimer = null;
    }
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {
        // ignore
      });
    }
    state.audioCtx = null;
    state.analyser = null;
  }

  function initRecognition() {
    if (!supportsSpeechRecognition || state.recognition) return;

    const recognition = new Recognition();
    recognition.lang = cfg.SPEECH_LANG || "zh-TW";
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = function () {
      state.listening = true;
      if (state.active) setStatus("正在聆聽...");
    };

    recognition.onresult = function (event) {
      const text = event.results && event.results[0] && event.results[0][0]
        ? event.results[0][0].transcript.trim()
        : "";
      if (text) handleUserInput(text);
    };

    recognition.onerror = function (event) {
      state.listening = false;
      handleSpeechError(event.error);
    };

    recognition.onend = function () {
      state.listening = false;
      if (state.active && !state.waitingAI && !state.speaking && !state.processingStt) {
        startBrowserListeningWithDelay(250);
      }
    };

    state.recognition = recognition;
  }

  function startBrowserListeningWithDelay(ms) {
    window.setTimeout(() => {
      if (!state.active || state.waitingAI || state.speaking || !state.recognition) return;
      try {
        state.recognition.start();
      } catch (_err) {
        // ignore
      }
    }, ms);
  }

  function stopBrowserRecognition() {
    if (!state.recognition) return;
    try {
      state.recognition.stop();
    } catch (_err) {
      // ignore
    }
  }

  function handleSpeechError(code) {
    if (code === "not-allowed" || code === "service-not-allowed") {
      setStatus("麥克風權限被拒，請允許麥克風後重整頁面。", "error");
      return;
    }
    if (code === "audio-capture") {
      setStatus("找不到可用麥克風，請檢查裝置。", "error");
      return;
    }
    if (code === "no-speech") {
      setStatus("沒有聽到聲音，請再說一次。", "warn");
      if (state.active && !state.waitingAI && !state.speaking && state.sttMode === "browser") {
        startBrowserListeningWithDelay(400);
      }
      return;
    }
    setStatus(`語音辨識錯誤：${code || "unknown"}`, "warn");
  }

  function getBestRecorderMimeType() {
    if (!supportsMediaRecorder) return "";
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
      "audio/ogg"
    ];
    for (const type of candidates) {
      if (window.MediaRecorder.isTypeSupported(type)) return type;
    }
    return "";
  }

  function computeRms(analyser) {
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const normalized = (data[i] - 128) / 128;
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / data.length);
  }

  function scheduleVadTick(delayMs) {
    if (state.vadTimer) window.clearTimeout(state.vadTimer);
    state.vadTimer = window.setTimeout(vadTick, delayMs);
  }

  function startServerSegment() {
    if (!state.micStream || state.isRecordingSegment || !supportsMediaRecorder) return;

    const mimeType = getBestRecorderMimeType();
    let recorder = null;
    try {
      recorder = mimeType
        ? new MediaRecorder(state.micStream, { mimeType })
        : new MediaRecorder(state.micStream);
    } catch (_err) {
      setStatus("目前瀏覽器不支援錄音，請改用手動輸入。", "error");
      return;
    }

    state.recordChunks = [];
    state.recordMimeType = mimeType || "audio/webm";
    state.mediaRecorder = recorder;
    state.discardSegment = false;
    state.isRecordingSegment = true;
    state.vadSilenceMs = 0;
    state.segmentStartedAt = Date.now();
    clearIdleFollowUpTimer();
    setStatus("偵測到你在說話...");

    recorder.ondataavailable = function (event) {
      if (event.data && event.data.size > 0) {
        state.recordChunks.push(event.data);
      }
    };

    recorder.onerror = function () {
      state.isRecordingSegment = false;
      setStatus("錄音失敗，請檢查麥克風權限。", "error");
    };

    recorder.onstop = async function () {
      const shouldDiscard = state.discardSegment;
      state.discardSegment = false;
      state.isRecordingSegment = false;

      const chunks = state.recordChunks.slice();
      state.recordChunks = [];
      state.mediaRecorder = null;

      if (shouldDiscard || !state.active) return;

      const blob = new Blob(chunks, { type: state.recordMimeType });
      if (blob.size < STT_MIN_BLOB_BYTES) {
        if (state.active && !state.waitingAI && !state.speaking) {
          setStatus("沒聽清楚，請再說一次。", "warn");
        }
        return;
      }
      await processServerSttBlob(blob);
    };

    try {
      recorder.start();
    } catch (_err) {
      state.isRecordingSegment = false;
      setStatus("無法開始錄音，請重整後再試。", "error");
    }
  }

  function stopServerSegment(discard) {
    if (!state.mediaRecorder) return;
    if (state.mediaRecorder.state === "inactive") {
      state.isRecordingSegment = false;
      return;
    }
    state.discardSegment = Boolean(discard);
    try {
      state.mediaRecorder.stop();
    } catch (_err) {
      // ignore
    }
  }

  async function vadTick() {
    if (!state.active || state.sttMode !== "server") return;
    if (state.vadMonitorBusy) {
      scheduleVadTick(STT_MONITOR_MS);
      return;
    }

    state.vadMonitorBusy = true;
    try {
      if (state.waitingAI || state.speaking || state.processingStt) {
        return;
      }

      if (!state.analyser) {
        await ensureVadGraph();
      }
      if (!state.analyser) return;

      const rms = computeRms(state.analyser);

      if (!state.isRecordingSegment) {
        if (rms >= STT_START_THRESHOLD) {
          state.vadArmedMs += STT_MONITOR_MS;
          if (state.vadArmedMs >= STT_ARM_MS) {
            state.vadArmedMs = 0;
            startServerSegment();
          }
        } else {
          state.vadArmedMs = 0;
        }
      } else {
        const elapsed = Date.now() - state.segmentStartedAt;
        if (rms >= STT_END_THRESHOLD) {
          state.vadSilenceMs = 0;
        } else {
          state.vadSilenceMs += STT_MONITOR_MS;
        }

        if (state.vadSilenceMs >= STT_SILENCE_MS || elapsed >= STT_MAX_SEGMENT_MS) {
          stopServerSegment(false);
        }
      }
    } catch (_err) {
      setStatus("麥克風初始化失敗。", "error");
    } finally {
      state.vadMonitorBusy = false;
      if (state.active && state.sttMode === "server") {
        scheduleVadTick(STT_MONITOR_MS);
      }
    }
  }

  async function startServerListening() {
    if (!state.active || state.sttMode !== "server") return;
    if (state.waitingAI || state.speaking || state.processingStt) return;

    await ensureVadGraph();
    state.listening = true;
    setStatus("正在自動聆聽...");
    scheduleVadTick(80);
  }

  function stopServerListening(discardCurrentSegment) {
    state.listening = false;
    if (state.vadTimer) {
      window.clearTimeout(state.vadTimer);
      state.vadTimer = null;
    }
    state.vadArmedMs = 0;
    state.vadSilenceMs = 0;
    if (state.isRecordingSegment || state.mediaRecorder) {
      stopServerSegment(discardCurrentSegment);
    }
  }

  async function transcribeWithServerStt(blob) {
    const url = cfg.STT_API_PATH || "/api/stt";
    let response = null;

    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": blob.type || "application/octet-stream",
          "X-Audio-Mime": blob.type || "application/octet-stream"
        },
        body: blob
      });
    } catch (_err) {
      throw new Error("無法連到本機 STT 服務，請確認 `node server.js` 正在執行。");
    }

    const raw = await response.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch (_err) {
      data = { error: raw || "unknown" };
    }

    if (!response.ok) {
      if (response.status === 503) {
        throw new Error("本機 STT 尚未設定完成，請先安裝 whisper-cli 並下載模型。");
      }
      if (response.status === 500) {
        throw new Error(data.detail || "本機 STT 執行失敗，請檢查 whisper-cli / ffmpeg / 模型路徑。");
      }
      throw new Error(data.error || `STT 錯誤（${response.status}）`);
    }

    const text = data && typeof data.text === "string" ? data.text.trim() : "";
    return text;
  }

  async function processServerSttBlob(blob) {
    if (!state.active) return;
    state.processingStt = true;
    setStatus("語音轉文字中...");

    try {
      const text = await transcribeWithServerStt(blob);
      const cleanedText = sanitizeSttText(text);
      if (!cleanedText) {
        setStatus("沒聽清楚，請再說一次。", "warn");
        return;
      }
      await handleUserInput(cleanedText);
    } catch (err) {
      const msg = err && err.message ? err.message : "STT 未知錯誤";
      setStatus(msg, "error");
    } finally {
      state.processingStt = false;
      if (state.active && !state.waitingAI && !state.speaking) {
        resumeListening();
      }
    }
  }

  function pauseListening() {
    clearIdleFollowUpTimer();
    if (state.sttMode === "browser") {
      stopBrowserRecognition();
      state.listening = false;
      return;
    }
    stopServerListening(true);
  }

  function resumeListening() {
    clearIdleFollowUpTimer();
    if (!state.active || state.waitingAI || state.speaking || state.processingStt) return;
    if (state.sttMode === "browser") {
      startBrowserListeningWithDelay(180);
      scheduleIdleFollowUpTimer();
      return;
    }
    startServerListening()
      .then(() => {
        scheduleIdleFollowUpTimer();
      })
      .catch(() => {
        setStatus("麥克風未就緒。", "error");
        // 純文字模式仍然要能運作 10 秒催促
        scheduleIdleFollowUpTimer();
      });
  }

  async function askOllama(extraMessages) {
    const url = `${cfg.OLLAMA_API_BASE || "/api"}/chat`;
    const appendedMessages = Array.isArray(extraMessages) ? extraMessages : [];
    const payload = {
      model: cfg.OLLAMA_MODEL || "llama3.2:3b",
      stream: false,
      options: {
        temperature: 0.5,
        num_predict: 120
      },
      messages: [{ role: "system", content: cfg.SYSTEM_PROMPT || "" }].concat(state.history, appendedMessages)
    };

    let response = null;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (_err) {
      throw new Error("網路或 CORS 連線失敗，請確認使用 `node server.js` 啟動。");
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 502) {
        throw new Error("Ollama 未啟動或無法連線，請先執行 `ollama serve`。");
      }
      if (response.status === 404) {
        if (body.toLowerCase().includes("model")) {
          throw new Error("找不到模型，請先 `ollama pull` 對應模型名稱。");
        }
        throw new Error("找不到 API，請確認 server.js 正在執行。");
      }
      if (response.status === 405) {
        throw new Error("AI API 回傳 405。請用 `node server.js` 啟動並從正確網址進入。");
      }
      throw new Error(`AI 服務錯誤（${response.status}）：${body.slice(0, 120)}`);
    }

    const data = await response.json().catch(() => null);
    const reply = data && data.message && data.message.content ? data.message.content.trim() : "";
    if (!reply) {
      throw new Error("AI 沒有回覆，請再試一次。");
    }
    return reply;
  }

  async function speak(text) {
    if (!supportsTTS) {
      setStatus("瀏覽器不支援語音朗讀（已顯示文字回覆）。", "warn");
      return;
    }

    const forcedName = String(cfg.TTS_VOICE_NAME || "").trim();
    if (!state.preferredVoice) {
      refreshPreferredVoice();
    }

    if (forcedName && !state.preferredVoice) {
      setStatus(`找不到 ${forcedName} 語音，先用系統語音播放。`, "warn");
    }

    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = cfg.TTS_LANG || "zh-TW";
      utterance.rate = Number(cfg.TTS_RATE) || 1;
      utterance.pitch = Number(cfg.TTS_PITCH) || 1;
      utterance.volume = 1;
      let finished = false;
      let started = false;

      const startTimeout = window.setTimeout(() => {
        if (finished || started) return;
        finished = true;
        state.speaking = false;
        setStatus("瀏覽器擋住自動發聲，請先點一下畫面。", "warn");
        resolve();
      }, TTS_EVENT_TIMEOUT_MS);

      if (state.preferredVoice) {
        utterance.voice = state.preferredVoice;
      }

      utterance.onstart = function () {
        started = true;
        state.speaking = true;
        setStatus("AI 朗讀中...");
      };

      utterance.onend = function () {
        if (finished) return;
        finished = true;
        window.clearTimeout(startTimeout);
        state.speaking = false;
        if (state.active) {
          resumeListening();
        } else {
          setStatus("待命中");
        }
        resolve();
      };

      utterance.onerror = function () {
        if (finished) return;
        finished = true;
        window.clearTimeout(startTimeout);
        state.speaking = false;
        setStatus("語音朗讀失敗（已顯示文字回覆）。", "warn");
        resolve();
      };

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    });
  }

  async function presentAssistantReply(reply) {
    if (!reply) return;
    pushHistory("assistant", reply);
    await speak(reply);
  }

  async function handleUserInput(text) {
    if (!text) return;
    if (!state.active) {
      setStatus("系統尚未啟動，正在重新啟動...");
      await startConversation();
      if (!state.active) return;
    }

    clearIdleFollowUpTimer();
    state.idleFollowUpCount = 0;
    pauseListening();

    pushHistory("user", text);

    state.waitingAI = true;
    setStatus("AI 思考中...");

    try {
      const reply = await askOllama();
      await presentAssistantReply(reply);
    } catch (err) {
      const msg = err && err.message ? err.message : "未知錯誤";
      setStatus(msg, "error");
    } finally {
      state.waitingAI = false;
      if (state.active && !state.speaking) {
        resumeListening();
      }
    }
  }

  async function startConversation() {
    if (state.active) return;
    state.active = true;
    state.idleFollowUpCount = 0;
    clearIdleFollowUpTimer();
    setButtons();
    setStatus("正在啟動...");

    let micReady = false;
    try {
      await ensureMicStream();
      micReady = true;
    } catch (err) {
      if (err && err.name === "NotAllowedError") {
        setStatus("麥克風權限被拒，請允許權限後重整頁面。", "error");
      } else {
        setStatus("請檢查麥克風權限或裝置。", "error");
      }
      if (isMobileBrowser) {
        focusTextInputForMobileDictation();
      }
    }

    if (state.sttMode === "browser") {
      if (supportsSpeechRecognition && micReady) {
        initRecognition();
      } else {
        state.sttMode = "server";
        applySpeechModeHint();
      }
    }

    await warmupPreferredVoice();

    const opening = (cfg.OPENING_MESSAGE || "").trim();
    if (opening) {
      await presentAssistantReply(opening);
    }

    if (!state.waitingAI && !state.speaking) {
      if (micReady) {
        resumeListening();
      } else {
        // 即使沒有麥克風，也照常啟用文字訊息催促
        scheduleIdleFollowUpTimer();
      }
    }
  }

  function stopConversation() {
    state.active = false;
    state.waitingAI = false;
    state.speaking = false;
    state.processingStt = false;
    state.idleFollowUpRunning = false;
    state.idleFollowUpCount = 0;
    clearIdleFollowUpTimer();

    pauseListening();
    stopBrowserRecognition();

    if (supportsTTS) {
      window.speechSynthesis.cancel();
    }

    cleanupVadGraph();
    stopMicStream();

    setButtons();
    setStatus("已停止。");
  }

  function onSendClick() {
    const text = el.textInput && el.textInput.value ? el.textInput.value.trim() : "";
    if (!text) return;
    el.textInput.value = "";
    handleUserInput(text);
  }

  function scheduleAutoStart() {
    if (cfg.AUTO_START_ON_LOAD === false || state.autoStartScheduled) return;
    state.autoStartScheduled = true;
    const delay = Math.max(0, Number(cfg.AUTO_START_DELAY_MS) || 500);
    window.setTimeout(() => {
      startConversation().catch(() => {
        setStatus("自動啟動失敗，請按開始對話重試。", "warn");
      });
    }, delay);
  }

  function init() {
    setButtons();
    applySpeechModeHint();

    if (supportsTTS) {
      refreshPreferredVoice();
      if (typeof window.speechSynthesis.addEventListener === "function") {
        window.speechSynthesis.addEventListener("voiceschanged", refreshPreferredVoice);
      } else {
        window.speechSynthesis.onvoiceschanged = refreshPreferredVoice;
      }
    } else if (el.voiceInfo) {
      el.voiceInfo.textContent = "此瀏覽器不支援語音朗讀";
    }

    if (el.startBtn) el.startBtn.addEventListener("click", startConversation);
    if (el.stopBtn) el.stopBtn.addEventListener("click", stopConversation);
    if (el.sendBtn) el.sendBtn.addEventListener("click", onSendClick);

    if (el.focusInputBtn) {
      el.focusInputBtn.addEventListener("click", function () {
        focusTextInputForMobileDictation();
        setStatus("可使用手機鍵盤上的麥克風輸入。", "warn");
      });
    }
    if (el.voiceSelect) {
      el.voiceSelect.addEventListener("change", onVoiceSelectChange);
    }
    if (el.refreshVoiceBtn) {
      el.refreshVoiceBtn.addEventListener("click", function () {
        refreshPreferredVoice();
        setStatus("已重新載入語音清單。");
      });
    }
    if (el.previewVoiceBtn) {
      el.previewVoiceBtn.addEventListener("click", onPreviewVoiceClick);
    }
    if (el.textInput) {
      el.textInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter") onSendClick();
      });
    }

    if (cfg.AUTO_START_ON_LOAD !== false && el.startBtn) {
      el.startBtn.textContent = "重新開始";
    }
    scheduleAutoStart();
  }

  init();
})();
