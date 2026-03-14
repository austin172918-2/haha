const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { randomUUID } = require("crypto");

const fsp = fs.promises;
const ROOT_DIR = __dirname;

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const OLLAMA_BASE = process.env.OLLAMA_BASE || "http://127.0.0.1:11434";

const STT_ENABLED = process.env.STT_ENABLED !== "0";
const STT_COMMAND = process.env.STT_COMMAND || "whisper-cli";
const STT_MODEL_PATH = resolveSttModelPath();
const STT_LANGUAGE = process.env.STT_LANGUAGE || "zh";
const STT_TIMEOUT_MS = Number(process.env.STT_TIMEOUT_MS || 120000);
const STT_MAX_BODY_BYTES = Number(process.env.STT_MAX_BODY_BYTES || 25 * 1024 * 1024);
const FFMPEG_COMMAND = process.env.FFMPEG_COMMAND || "ffmpeg";
const STT_NO_SPEECH_THOLD = Number(process.env.STT_NO_SPEECH_THOLD || 0.45);
const STT_LOGPROB_THOLD = Number(process.env.STT_LOGPROB_THOLD || -0.9);
const STT_ENTROPY_THOLD = Number(process.env.STT_ENTROPY_THOLD || 2.2);
const STT_INITIAL_PROMPT = process.env.STT_INITIAL_PROMPT
  || "早晨語音對話。常見詞：有、沒有、坐起來、站起來、洗臉、喝水、好了、還沒。";
const STT_SUPPRESS_REGEX = process.env.STT_SUPPRESS_REGEX
  || "[Tt]hanks? for watching|[Tt]hank you for watching|[Ss]ubtitles?|字幕";
const STT_HALLUCINATION_PHRASES = (
  process.env.STT_HALLUCINATION_PHRASES
  || "謝謝觀看,谢谢观看,感謝觀看,感谢观看,thanks for watching,thank you for watching,字幕由"
)
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

const commandExistsCache = new Map();

function sendJson(res, statusCode, data, extraHeaders) {
  res.writeHead(
    statusCode,
    Object.assign(
      { "Content-Type": "application/json; charset=utf-8" },
      extraHeaders || {}
    )
  );
  res.end(JSON.stringify(data));
}

function getCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Audio-Mime"
  };
}

function readRequestBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function readRequestBodyText(req, maxBytes) {
  const buf = await readRequestBodyBuffer(req, maxBytes);
  return buf.toString("utf8");
}

function runCommand(command, args, timeoutMs, maxBuffer) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs || 30000,
        maxBuffer: maxBuffer || 10 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

async function commandExists(command) {
  if (commandExistsCache.has(command)) {
    return commandExistsCache.get(command);
  }

  let exists = false;
  if (command.includes("/") || command.startsWith(".")) {
    exists = fs.existsSync(command);
  } else {
    try {
      await runCommand("which", [command], 3000, 128 * 1024);
      exists = true;
    } catch (_err) {
      exists = false;
    }
  }

  commandExistsCache.set(command, exists);
  return exists;
}

function resolveAudioExtension(mime) {
  const normalized = String(mime || "").toLowerCase();
  if (normalized.includes("wav")) return ".wav";
  if (normalized.includes("ogg")) return ".ogg";
  if (normalized.includes("mp4") || normalized.includes("m4a")) return ".m4a";
  if (normalized.includes("webm")) return ".webm";
  return ".bin";
}

function resolveSttModelPath() {
  if (process.env.STT_MODEL_PATH) return process.env.STT_MODEL_PATH;

  const candidates = [
    path.join(ROOT_DIR, "models", "ggml-small.bin"),
    path.join(ROOT_DIR, "models", "ggml-base.bin")
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[1];
}

function normalizeForSttFilter(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function filterHallucinatedText(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  const normalized = normalizeForSttFilter(raw);

  for (const phrase of STT_HALLUCINATION_PHRASES) {
    const blocked = normalizeForSttFilter(phrase);
    if (!blocked) continue;
    if (normalized === blocked) return "";
    if (normalized.length <= blocked.length + 2 && normalized.includes(blocked)) return "";
  }
  return raw;
}

async function handleChatProxy(req, res) {
  const cors = getCorsHeaders();

  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method Not Allowed" }, cors);
    return;
  }

  let incomingBody = "";
  try {
    incomingBody = await readRequestBodyText(req, 1024 * 1024);
  } catch (err) {
    sendJson(res, 400, { error: "Invalid request body", detail: err.message }, cors);
    return;
  }

  let payload = null;
  try {
    payload = JSON.parse(incomingBody || "{}");
  } catch (_err) {
    sendJson(res, 400, { error: "Body must be valid JSON" }, cors);
    return;
  }

  try {
    const upstream = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const text = await upstream.text();
    res.writeHead(upstream.status, {
      ...cors,
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8"
    });
    res.end(text);
  } catch (err) {
    sendJson(
      res,
      502,
      {
        error: "Cannot connect to Ollama",
        detail: err.message
      },
      cors
    );
  }
}

async function handleSttProxy(req, res) {
  const cors = getCorsHeaders();

  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method Not Allowed" }, cors);
    return;
  }

  if (!STT_ENABLED) {
    sendJson(
      res,
      503,
      { error: "STT backend disabled. Set STT_ENABLED=1 to enable." },
      cors
    );
    return;
  }

  const whisperReady = await commandExists(STT_COMMAND);
  if (!whisperReady) {
    sendJson(
      res,
      503,
      {
        error: "whisper-cli not found",
        detail: "Install whisper.cpp first, then restart server."
      },
      cors
    );
    return;
  }

  if (!fs.existsSync(STT_MODEL_PATH)) {
    sendJson(
      res,
      503,
      {
        error: "whisper model not found",
        detail: `Missing model file at: ${STT_MODEL_PATH}`
      },
      cors
    );
    return;
  }

  const ffmpegReady = await commandExists(FFMPEG_COMMAND);
  if (!ffmpegReady) {
    sendJson(
      res,
      503,
      {
        error: "ffmpeg not found",
        detail: "Install ffmpeg first, then restart server."
      },
      cors
    );
    return;
  }

  let audioBuffer = null;
  try {
    audioBuffer = await readRequestBodyBuffer(req, STT_MAX_BODY_BYTES);
  } catch (err) {
    sendJson(res, 400, { error: "Invalid audio body", detail: err.message }, cors);
    return;
  }

  if (!audioBuffer || audioBuffer.length < 400) {
    sendJson(res, 400, { error: "Audio body too small" }, cors);
    return;
  }

  const mime = req.headers["x-audio-mime"] || req.headers["content-type"] || "";
  const ext = resolveAudioExtension(mime);
  const workDir = path.join(os.tmpdir(), `codex2-stt-${randomUUID()}`);
  const inputPath = path.join(workDir, `input_raw${ext}`);
  const wavPath = path.join(workDir, "input_norm.wav");
  const outPrefix = path.join(workDir, "result");
  const outTxtPath = `${outPrefix}.txt`;

  try {
    await fsp.mkdir(workDir, { recursive: true });
    await fsp.writeFile(inputPath, audioBuffer);

    // 統一轉成 16k mono wav，讓 whisper-cli 輸入更穩定
    await runCommand(
      FFMPEG_COMMAND,
      [
        "-y",
        "-i", inputPath,
        "-ac", "1",
        "-ar", "16000",
        "-af", "highpass=f=90,lowpass=f=7500",
        "-f", "wav",
        wavPath
      ],
      30000,
      10 * 1024 * 1024
    );

    const whisperArgs = [
      "-m", STT_MODEL_PATH,
      "-f", wavPath,
      "-l", STT_LANGUAGE,
      "-nf",
      "-tp", "0",
      "-et", String(STT_ENTROPY_THOLD),
      "-nth", String(STT_NO_SPEECH_THOLD),
      "-lpt", String(STT_LOGPROB_THOLD),
      "-sns",
      "-otxt",
      "-of", outPrefix,
      "-nt",
      "-np"
    ];

    if (STT_INITIAL_PROMPT.trim()) {
      whisperArgs.push("--prompt", STT_INITIAL_PROMPT.trim());
    }
    if (STT_SUPPRESS_REGEX.trim()) {
      whisperArgs.push("--suppress-regex", STT_SUPPRESS_REGEX.trim());
    }

    await runCommand(STT_COMMAND, whisperArgs, STT_TIMEOUT_MS, 20 * 1024 * 1024);

    const text = filterHallucinatedText(await fsp.readFile(outTxtPath, "utf8"));
    sendJson(res, 200, { text }, cors);
  } catch (err) {
    sendJson(
      res,
      500,
      {
        error: "STT execution failed",
        detail: err.stderr || err.stdout || err.message
      },
      cors
    );
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {
      // ignore
    });
  }
}

function serveStatic(req, res, pathname) {
  const cleanPath = pathname === "/" ? "/index.html" : pathname;
  const resolvedPath = path.normalize(path.join(ROOT_DIR, decodeURIComponent(cleanPath)));

  if (!resolvedPath.startsWith(ROOT_DIR)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.readFile(resolvedPath, (err, data) => {
    if (err) {
      if (err.code === "ENOENT") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Server Error");
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream"
    });
    res.end(data);
  });
}

function getLanUrls(port) {
  const networkMap = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(networkMap)) {
    const addresses = networkMap[name] || [];
    for (const addr of addresses) {
      if (addr && addr.family === "IPv4" && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

function requestHandler(req, res) {
  const fallbackHost = `${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${PORT}`;
  const parsedUrl = new URL(req.url, `http://${req.headers.host || fallbackHost}`);

  if (parsedUrl.pathname === "/api/chat") {
    handleChatProxy(req, res);
    return;
  }

  if (parsedUrl.pathname === "/api/stt") {
    handleSttProxy(req, res);
    return;
  }

  if (parsedUrl.pathname === "/api/health") {
    sendJson(
      res,
      200,
      {
        ok: true,
        ollamaBase: OLLAMA_BASE,
        stt: {
          enabled: STT_ENABLED,
          command: STT_COMMAND,
          modelPath: STT_MODEL_PATH,
          language: STT_LANGUAGE,
          entropyThreshold: STT_ENTROPY_THOLD,
          noSpeechThreshold: STT_NO_SPEECH_THOLD,
          logprobThreshold: STT_LOGPROB_THOLD
        }
      },
      getCorsHeaders()
    );
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  serveStatic(req, res, parsedUrl.pathname);
}

let runtimeInfoPrinted = false;

async function printRuntimeInfoOnce() {
  if (runtimeInfoPrinted) return;
  runtimeInfoPrinted = true;

  const whisperReady = await commandExists(STT_COMMAND);
  const ffmpegReady = await commandExists(FFMPEG_COMMAND);
  const modelReady = fs.existsSync(STT_MODEL_PATH);

  console.log(`Proxying Ollama requests to ${OLLAMA_BASE}/api/chat`);
  console.log(`STT endpoint: /api/stt (${STT_ENABLED ? "enabled" : "disabled"})`);
  console.log(`STT deps -> whisper-cli: ${whisperReady ? "ok" : "missing"}, ffmpeg: ${ffmpegReady ? "ok" : "missing"}`);
  console.log(`STT model -> ${modelReady ? STT_MODEL_PATH : `missing: ${STT_MODEL_PATH}`}`);
  console.log(`STT thresholds -> no-speech: ${STT_NO_SPEECH_THOLD}, logprob: ${STT_LOGPROB_THOLD}, entropy: ${STT_ENTROPY_THOLD}`);
}

function printBindUrls(port) {
  if (HOST === "0.0.0.0") {
    console.log(`Local web app running at http://127.0.0.1:${port}`);
    const lanUrls = getLanUrls(port);
    for (const url of lanUrls) {
      console.log(`Mobile (same Wi-Fi): ${url}`);
    }
  } else {
    console.log(`Local web app running at http://${HOST}:${port}`);
  }
}

const httpServer = http.createServer(requestHandler);

httpServer.listen(PORT, HOST, async () => {
  printBindUrls(PORT);
  await printRuntimeInfoOnce();
});
