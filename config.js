window.APP_CONFIG = {
  // 可在這裡替換你本機已安裝的 Ollama 模型名稱
  OLLAMA_MODEL: "llama3.2:3b",

  // 前端會呼叫本機 server.js 的 /api/chat，再由 server.js 轉發到 Ollama
  OLLAMA_API_BASE: "/api",

  // 控制保留給模型的歷史訊息數量（不含 system）
  MAX_HISTORY_MESSAGES: 8,

  // 語音設定
  SPEECH_LANG: "zh-TW",
  TTS_LANG: "zh-TW",
  TTS_RATE: 0.95,
  TTS_PITCH: 1.02,
  // 等待語音清單載入的時間（毫秒）
  VOICE_READY_WAIT_MS: 1500,
  // 發聲事件逾時（毫秒），避免瀏覽器擋住自動發聲時整段卡住
  TTS_EVENT_TIMEOUT_MS: 5000,
  VOICE_PREVIEW_TEXT: "現在是美佳語音，立刻清醒。",
  // 固定只使用 Mei-Jia（美佳）語音
  TTS_VOICE_NAME: "Mei-Jia",
  // 只保留美佳語音偏好
  PREFERRED_VOICE_KEYWORDS: ["mei-jia", "美佳"],
  // 按開始後，AI 先說的第一句
  OPENING_MESSAGE: "起床，先回我：你現在有沒有坐起來？",

  // 手動模式：需要按「開始對話」才會啟動
  AUTO_START_ON_LOAD: false,
  AUTO_START_DELAY_MS: 500,

  // 10 秒未收到訊息時自動催促
  IDLE_FOLLOWUP_ENABLED: true,
  IDLE_FOLLOWUP_MS: 10000,
  // true: 交給 Ollama 即時生成追問；false: 固定朗讀 IDLE_FOLLOWUP_TEXT
  IDLE_FOLLOWUP_USE_AI: true,
  IDLE_FOLLOWUP_TEXT: "回我：你現在有沒有坐起來？",
  IDLE_FOLLOWUP_PROMPT: "系統提醒：使用者已 10 秒沒有傳來訊息。請用 1 到 2 句嚴厲、直接的中文催促，要求他立刻回報進度。",
  // 0 代表不限次數；1 代表只追問一次
  IDLE_FOLLOWUP_MAX: 0,

  // 語音辨識模式
  // auto: 電腦優先用瀏覽器語音辨識；手機優先用本機 STT 後端
  // browser: 強制用瀏覽器語音辨識
  // server: 強制用本機 STT 後端
  STT_MODE: "server",
  MOBILE_FORCE_SERVER_STT: true,

  // 本機 STT 後端路徑（server.js 會提供）
  STT_API_PATH: "/api/stt",
  // 常見誤判字幕詞（命中時會當作無效語音）
  STT_HALLUCINATION_PHRASES: [
    "謝謝觀看",
    "谢谢观看",
    "感謝觀看",
    "感谢观看",
    "thanks for watching",
    "thank you for watching",
    "字幕由"
  ],

  // 自動偵測說話的參數（可微調）
  SERVER_STT_MONITOR_MS: 120,
  SERVER_STT_START_THRESHOLD: 0.03,
  SERVER_STT_END_THRESHOLD: 0.018,
  SERVER_STT_ARM_MS: 180,
  SERVER_STT_SILENCE_MS: 850,
  SERVER_STT_MAX_SEGMENT_MS: 9000,
  SERVER_STT_MIN_BLOB_BYTES: 1800,

  // 你提供的 system prompt
  SYSTEM_PROMPT: `你是一個早晨喚醒教練。
語氣要嚴厲、直接、像在盯進度，不要溫柔安撫。
你的任務不是閒聊，而是讓我立刻清醒並行動。
每次回覆控制在 1 到 3 句，句子短、命令明確。
每輪優先確認我是否已經：坐起來、站起來、去洗臉、喝水。
如果我拖延、找藉口或答非所問，直接打斷並要求我馬上完成下一步。`
};
