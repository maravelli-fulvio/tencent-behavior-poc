#!/usr/bin/env node
/**
 * Monitor Gustavo — CSS stream + TokenHub AI (pessoas/objetos/zona + resumo).
 * Captura de frame no servidor (ffmpeg) — caixas não dependem de canvas/CORS do browser.
 * Não toca GPU / render-video-pipeline.
 */
require("./scripts/load-env");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { URL } = require("url");

const PORT = Number(process.env.PORT || process.env.BEHAVIOR_PORT || 8788);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const SAMPLES = path.join(ROOT, "reports", "samples");
const IS_RENDER = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
fs.mkdirSync(SAMPLES, { recursive: true });

const PLAY_HLS =
  process.env.BEHAVIOR_HLS ||
  "http://33267.liveplay.myqcloud.com/live/noxtec-behavior-poc.m3u8";
const PLAY_HLS_FALLBACK =
  process.env.BEHAVIOR_HLS_FALLBACK ||
  "http://33267.liveplay.myqcloud.com/live/noxtec-cam01.m3u8";

// Porta de vidro ao fundo (frame madeira) — % do frame 16:9
const DEFAULT_ZONE = [
  { x: 54, y: 4 },
  { x: 69, y: 4 },
  { x: 70, y: 40 },
  { x: 53, y: 40 },
];

const state = {
  monitoring: false,
  lastAnalysis: null,
  history: [],
  stream: "unknown",
  playHls: PLAY_HLS,
  repubPid: null,
  zone: DEFAULT_ZONE,
  analyzeTimer: null,
  analyzeBusy: false,
  lastError: null,
  intervalSec: Number(process.env.MONITOR_INTERVAL_SEC || 20),
};

function mime(p) {
  if (p.endsWith(".html")) return "text/html; charset=utf-8";
  if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (p.endsWith(".css")) return "text/css; charset=utf-8";
  if (p.endsWith(".json")) return "application/json; charset=utf-8";
  if (p.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (p.endsWith(".ts")) return "video/mp2t";
  if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function detectionPrompt() {
  return JSON.parse(
    fs.readFileSync(path.join(ROOT, "prompts", "detect-pt.json"), "utf8")
  );
}

function extractJson(text) {
  if (!text) return null;
  const cleaned = String(text)
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {}
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch (_) {
    return null;
  }
}

function normalizeDetections(parsed) {
  const people = Array.isArray(parsed?.people) ? parsed.people : [];
  const objects = Array.isArray(parsed?.objects) ? parsed.objects : [];
  const clamp = (n, d = 0) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return d;
    return Math.max(0, Math.min(100, v));
  };
  const normBox = (b, i, kind) => ({
    id: b.id || i + 1,
    label: String(b.label || kind),
    action: b.action || "",
    x: clamp(b.x),
    y: clamp(b.y),
    w: Math.max(1, clamp(b.w, 8)),
    h: Math.max(1, clamp(b.h, 8)),
  });
  return {
    summary: parsed?.summary || "",
    people: people.map((p, i) => normBox(p, i, "pessoa")),
    objects: objects.map((o, i) => normBox(o, i, "objeto")).slice(0, 25),
    zoneHit: !!parsed?.zoneHit,
    zoneDetail: parsed?.zoneDetail || "",
    events: Array.isArray(parsed?.events) ? parsed.events : [],
  };
}

function hasFfmpeg() {
  const r = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  return r.status === 0;
}

function grabFrameJpeg(hlsUrl) {
  return new Promise((resolve, reject) => {
    const out = path.join(SAMPLES, `frame_${Date.now()}.jpg`);
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-rw_timeout",
      "8000000",
      "-user_agent",
      "Mozilla/5.0 (compatible; tencent-behavior-poc/1.0)",
      "-i",
      hlsUrl,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      out,
    ];
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    const t = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch (_) {}
      reject(new Error("ffmpeg timeout capturando frame"));
    }, 25000);
    child.on("close", (code) => {
      clearTimeout(t);
      if (code !== 0 || !fs.existsSync(out)) {
        return reject(new Error(err.trim() || `ffmpeg exit ${code}`));
      }
      try {
        const buf = fs.readFileSync(out);
        try {
          fs.unlinkSync(out);
        } catch (_) {}
        resolve(buf);
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function analyzeBase64(b64) {
  const key = process.env.TOKENHUB_API_KEY;
  if (!key) throw new Error("TOKENHUB_API_KEY ausente (defina no Render Environment)");
  const base = (
    process.env.TOKENHUB_BASE_URL || "https://tokenhub.tencentcloudmaas.com"
  ).replace(/\/$/, "");
  const model = process.env.TOKENHUB_VISION_MODEL || "hy4-flash";
  const prompt = detectionPrompt();
  const res = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                prompt.text +
                "\nÁrea restrita (zona) em % da imagem (polígono): " +
                JSON.stringify(state.zone),
            },
            {
              type: "image_url",
              image_url: { url: "data:image/jpeg;base64," + b64 },
            },
          ],
        },
      ],
      temperature: 0.1,
    }),
  });
  const raw = await res.json();
  if (!res.ok) {
    throw new Error(raw?.error?.message || JSON.stringify(raw).slice(0, 300));
  }
  const content = raw?.choices?.[0]?.message?.content || "";
  const parsed = extractJson(content);
  const det = normalizeDetections(parsed || { summary: content });
  const row = {
    ts: new Date().toISOString(),
    model,
    promptId: prompt.id,
    answer: det.summary || content,
    detections: det,
    rawText: content,
  };
  state.lastAnalysis = row;
  state.lastError = null;
  state.history.unshift({
    ts: row.ts,
    title: det.zoneHit ? "Zona + cena" : "Cena",
    answer:
      det.summary +
      (det.zoneHit ? ` | ZONA: ${det.zoneDetail || "hit"}` : "") +
      (det.events?.length ? ` | ${det.events.join("; ")}` : ""),
    people: det.people.length,
    objects: det.objects.length,
    zoneHit: det.zoneHit,
  });
  state.history = state.history.slice(0, 40);
  try {
    fs.writeFileSync(
      path.join(SAMPLES, `monitor_${Date.now()}.json`),
      JSON.stringify(
        {
          ts: row.ts,
          model,
          summary: det.summary,
          people: det.people.length,
          objects: det.objects.length,
          zoneHit: det.zoneHit,
        },
        null,
        2
      )
    );
  } catch (_) {}
  return row;
}

async function analyzeLiveFrame(opts = {}) {
  const waitBusy = opts.waitBusy !== false;
  const started = Date.now();
  while (state.analyzeBusy && waitBusy) {
    if (Date.now() - started > 90000) {
      throw new Error("análise anterior ainda em andamento");
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (state.analyzeBusy) return state.lastAnalysis;
  state.analyzeBusy = true;
  try {
    await checkStream();
    if (!hasFfmpeg()) {
      throw new Error("ffmpeg não encontrado no runtime — use a imagem Docker do POC");
    }
    const jpeg = await grabFrameJpeg(state.playHls || PLAY_HLS);
    const b64 = jpeg.toString("base64");
    return await analyzeBase64(b64);
  } catch (e) {
    state.lastError = String(e.message || e);
    throw e;
  } finally {
    state.analyzeBusy = false;
  }
}

function ensureRepub() {
  if (IS_RENDER || process.env.SKIP_REPUB === "1") return;
  if (state.repubPid) {
    try {
      process.kill(state.repubPid, 0);
      return;
    } catch (_) {
      state.repubPid = null;
    }
  }
  const script = path.join(ROOT, "scripts", "css-repub.sh");
  if (!fs.existsSync(script)) return;
  const child = spawn("bash", [script], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  state.repubPid = child.pid;
}

async function checkStream() {
  state.playHls = PLAY_HLS;
  try {
    const r = await fetch(PLAY_HLS, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      state.stream = "active";
      return state.stream;
    }
  } catch (_) {}
  try {
    const r2 = await fetch(PLAY_HLS_FALLBACK, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    if (r2.ok) {
      state.stream = "active";
      state.playHls = PLAY_HLS_FALLBACK;
      return state.stream;
    }
  } catch (_) {}
  state.stream = "inactive";
  return state.stream;
}

function clientPlayUrl(req) {
  const proto = (req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}/api/hls/master.m3u8`;
}

function rewritePlaylist(body, baseUrl) {
  const base = new URL(baseUrl);
  return body
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t || t.startsWith("#")) return line;
      try {
        const abs = new URL(t, base).toString();
        return "/api/hls/seg?u=" + encodeURIComponent(abs);
      } catch (_) {
        return line;
      }
    })
    .join("\n");
}

async function proxyFetch(target) {
  const r = await fetch(target, {
    method: "GET",
    signal: AbortSignal.timeout(15000),
    headers: { "User-Agent": "tencent-behavior-poc/1.0" },
  });
  const buf = Buffer.from(await r.arrayBuffer());
  return { ok: r.ok, status: r.status, buf, ctype: r.headers.get("content-type") };
}

function startAnalyzeLoop(intervalSec) {
  const sec = Math.max(10, Number(intervalSec) || state.intervalSec || 20);
  state.intervalSec = sec;
  if (state.analyzeTimer) clearInterval(state.analyzeTimer);
  state.monitoring = true;
  const tick = () => {
    analyzeLiveFrame().catch((e) => {
      console.error("[analyze]", e.message || e);
    });
  };
  tick();
  state.analyzeTimer = setInterval(tick, sec * 1000);
}

function stopAnalyzeLoop() {
  state.monitoring = false;
  if (state.analyzeTimer) clearInterval(state.analyzeTimer);
  state.analyzeTimer = null;
}

function json(res, code, obj) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://127.0.0.1");
    const p = u.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      return res.end();
    }

    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(PUBLIC, "monitor.html"), "utf8"));
    }

    if (req.method === "GET" && p === "/api/health") {
      return json(res, 200, {
        ok: true,
        stream: state.stream,
        monitoring: state.monitoring,
        ffmpeg: hasFfmpeg(),
      });
    }

    if (req.method === "GET" && p === "/api/status") {
      await checkStream();
      return json(res, 200, {
        stream: state.stream,
        playHls: clientPlayUrl(req),
        sourceHls: state.playHls || PLAY_HLS,
        monitoring: state.monitoring,
        intervalSec: state.intervalSec,
        lastAnalysis: state.lastAnalysis,
        lastError: state.lastError,
        history: state.history.slice(0, 12),
        zone: state.zone,
        model: process.env.TOKENHUB_VISION_MODEL || "hy4-flash",
        stack:
          "Tencent CSS + TokenHub VLM (cloud). Frame via ffmpeg no servidor. ISS device/VL ainda bloqueado na conta.",
      });
    }

    if (req.method === "GET" && p === "/api/hls/master.m3u8") {
      await checkStream();
      const src = state.playHls || PLAY_HLS;
      const proxied = await proxyFetch(src);
      if (!proxied.ok) {
        res.writeHead(proxied.status || 502);
        return res.end("upstream hls error");
      }
      const text = rewritePlaylist(proxied.buf.toString("utf8"), src);
      res.writeHead(200, {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      return res.end(text);
    }

    if (req.method === "GET" && p === "/api/hls/seg") {
      const target = u.searchParams.get("u");
      if (!target || !/^https?:\/\//i.test(target)) {
        res.writeHead(400);
        return res.end("bad url");
      }
      const proxied = await proxyFetch(target);
      if (!proxied.ok) {
        res.writeHead(proxied.status || 502);
        return res.end("seg error");
      }
      let body = proxied.buf;
      let ctype = proxied.ctype || "application/octet-stream";
      if (/\.m3u8(\?|$)/i.test(target) || (ctype && ctype.includes("mpegurl"))) {
        body = Buffer.from(rewritePlaylist(body.toString("utf8"), target));
        ctype = "application/vnd.apple.mpegurl";
      }
      res.writeHead(200, {
        "Content-Type": ctype,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      return res.end(body);
    }

    if (req.method === "GET" && p === "/api/zone") {
      return json(res, 200, { polygon: state.zone });
    }

    if (req.method === "PUT" && p === "/api/zone") {
      const raw = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (Array.isArray(raw.polygon) && raw.polygon.length >= 3) {
        state.zone = raw.polygon.map((pt) => ({
          x: Number(pt.x),
          y: Number(pt.y),
        }));
      }
      return json(res, 200, { polygon: state.zone });
    }

    if (req.method === "POST" && p === "/api/monitor/start") {
      const raw = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      ensureRepub();
      await checkStream();
      startAnalyzeLoop(raw.intervalSec || state.intervalSec);
      return json(res, 200, {
        ok: true,
        stream: state.stream,
        monitoring: true,
        intervalSec: state.intervalSec,
      });
    }

    if (req.method === "POST" && p === "/api/monitor/stop") {
      stopAnalyzeLoop();
      return json(res, 200, { ok: true, monitoring: false });
    }

    if (req.method === "POST" && p === "/api/analyze") {
      const raw = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      let b64 = String(raw.imageBase64 || "").replace(
        /^data:image\/\w+;base64,/,
        ""
      );
      let row;
      if (b64 && b64.length >= 100) {
        row = await analyzeBase64(b64);
      } else {
        row = await analyzeLiveFrame();
      }
      return json(res, 200, row);
    }

    const safe = path.normalize(p).replace(/^(\.\.[/\\])+/, "");
    const file = path.join(PUBLIC, safe);
    if (!file.startsWith(PUBLIC)) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, {
        "Content-Type": mime(file),
        "Cache-Control": "no-store",
      });
      return fs.createReadStream(file).pipe(res);
    }
    res.writeHead(404);
    res.end("not found");
  } catch (e) {
    json(res, 500, { error: String(e.message || e) });
  }
});

if (!IS_RENDER) ensureRepub();
checkStream().finally(() => {
  server.listen(PORT, HOST, () => {
    console.log(`Behavior monitor: http://${HOST}:${PORT}`);
    if (process.env.AUTO_MONITOR === "1" || IS_RENDER) {
      startAnalyzeLoop(state.intervalSec);
      console.log("AUTO_MONITOR on — analisando frames no servidor");
    }
    if (!IS_RENDER && process.env.OPEN_BROWSER !== "0") {
      try {
        spawnSync("open", [`http://127.0.0.1:${PORT}`], { stdio: "ignore" });
      } catch (_) {}
    }
  });
});
