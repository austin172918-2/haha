# 本機語音聊天網頁（Ollama + 自動語音聆聽）

這是一個可完全在本機免費運行的單頁語音聊天應用程式：
- 前端：`HTML + CSS + JavaScript`
- 本機 AI：`Ollama`
- 文字轉語音：瀏覽器 `SpeechSynthesis`
- 語音轉文字：
  - 電腦可用 `Web Speech API`
  - 手機可用本機 `whisper.cpp` 後端（`/api/stt`）
- 無需 OpenAI 或任何付費 API

## 專案檔案

- `index.html`：單頁介面
- `style.css`：樣式
- `app.js`：前端流程（自動啟動、自動聆聽、AI 對話、語音朗讀）
- `config.js`：可修改設定（含 `SYSTEM_PROMPT` 與自動聆聽參數）
- `server.js`：本機靜態伺服器 + Ollama 代理 + STT 代理
- `README.md`：使用說明

## 先決條件

1. 安裝 [Ollama](https://ollama.com/)
2. 安裝 Node.js（建議 18+）
3. 安裝 `ffmpeg`
4. 安裝 `whisper.cpp`（提供 `whisper-cli` 指令）

macOS（Homebrew）可用：

```bash
brew install ffmpeg whisper-cpp
```

## 下載 Whisper 模型（本機 STT 用）

在專案目錄執行：

```bash
cd /Users/austin/Documents/codex2
mkdir -p models
curl -L -o models/ggml-base.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
```

如果你要改模型路徑，可用環境變數 `STT_MODEL_PATH` 指定。
建議另外下載 `ggml-small.bin`，準確率通常會比 `base` 好：

```bash
cd /Users/austin/Documents/codex2
curl -L -o models/ggml-small.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin
```

`server.js` 會自動優先使用 `models/ggml-small.bin`（若存在）。

## 啟動步驟

1. 啟動 Ollama 服務

```bash
ollama serve
```

2. 下載聊天模型（預設使用 `llama3.2:3b`）

```bash
ollama pull llama3.2:3b
```

3. 啟動本機伺服器（含聊天代理與 STT）

```bash
cd /Users/austin/Documents/codex2
node server.js
```

4. 開啟瀏覽器

- 電腦：`http://127.0.0.1:3000`
- 手機（同 Wi-Fi）：`http://你的電腦IP:3000`

`server.js` 啟動後會印出 `Mobile (same Wi-Fi): http://...`，直接用那個網址。

## 使用流程（自動模式）

1. 打開頁面後會自動啟動（不用按「開始對話」）
2. AI 會先主動開場
3. 系統自動開始聆聽你的聲音
4. 若你超過 10 秒沒回話，AI 會自動追問
5. 你說話 -> 轉文字 -> 送到本機 Ollama -> AI 回覆 -> 自動朗讀
6. 可按「停止對話」中止

## 可調整設定（`config.js`）

- `SYSTEM_PROMPT`：AI 行為（目前為偏嚴厲教練風格）
- `AUTO_START_ON_LOAD`：是否載入即自動開始
- `IDLE_FOLLOWUP_MS`：幾毫秒沒回話就自動追問（預設 `10000`）
- `IDLE_FOLLOWUP_USE_AI`：是否用 Ollama 即時生成追問
- `IDLE_FOLLOWUP_PROMPT`：自動追問時送給模型的指令
- `STT_MODE`：`auto` / `browser` / `server`
- `MOBILE_FORCE_SERVER_STT`：手機是否強制走本機 STT
- `STT_API_PATH`：本機 STT API 路徑（預設 `/api/stt`）
- `TTS_VOICE_NAME`：目前固定 `Mei-Jia`

## 常見錯誤

- `whisper-cli not found`：
  安裝 `whisper-cpp`，重啟 `node server.js`
- `whisper model not found`：
  下載 `models/ggml-base.bin` 或設定正確 `STT_MODEL_PATH`
- `ffmpeg not found`：
  安裝 `ffmpeg`，重啟 `node server.js`
- `405 Not Allowed`：
  通常是網址不是這個專案的 `server.js`，請改用 `http://你的電腦IP:3000`
- `Ollama 未啟動`：
  先執行 `ollama serve`

## 備註

- 若你固定 `Mei-Jia` 但顯示找不到，請先在 macOS 系統語音下載「Mei-Jia（美佳）」
- 手機瀏覽器原生語音辨識支援不一，本專案已改為手機優先走本機 STT 後端
