#!/usr/bin/env node
/**
 * Monitor Gustavo — CSS stream + TokenHub AI + rastreador contínuo.
 * Repo isolado: tencent-behavior-poc (não toca render-video-pipeline / GPU).
 */
require("./scripts/load-env");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { URL } = require("url");
const {
  TrackPool,
  zoneHitsForPeople,
  normalizeObjectLabel,
  OBJECT_KEEP,
} = require("./lib/tracker");

const PORT = Number(process.env.PORT || process.env.BEHAVIOR_PORT || 8788);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const SAMPLES = path.join(ROOT, "reports", "samples");
const DATA = path.join(ROOT, "config");
const IS_RENDER = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
fs.mkdirSync(SAMPLES, { recursive: true });
fs.mkdirSync(DATA, { recursive: true });

const PLAY_HLS =
  process.env.BEHAVIOR_HLS ||
  "http://33267.liveplay.myqcloud.com/live/noxtec-behavior-poc.m3u8";
const PLAY_HLS_FALLBACK =
  process.env.BEHAVIOR_HLS_FALLBACK ||
  "http://33267.liveplay.myqcloud.com/live/noxtec-cam01.m3u8";

const CAMERA_ID = process.env.CAMERA_ID || "noxtec-cam01";

// Porta branca "Copa" (visão teto) — mesma DOOR_CEILING_ZONE do YOLO Live
const DEFAULT_ZONE = [
  { x: 56, y: 0 },
  { x: 71, y: 0 },
  { x: 72, y: 24 },
  { x: 55, y: 24 },
];

const ZONE_FILE = path.join(DATA, `zone-${CAMERA_ID}.json`);

function isBadDoorZone(pts) {
  if (!pts || pts.length < 3) return true;
  const xs = pts.map((p) => Number(p.x));
  const ys = pts.map((p) => Number(p.y));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const area = (maxX - minX) * (maxY - minY);
  // polígono alto demais (mesas) ou só painéis à direita da porta
  if (maxY > 32 && area >= 400) return true;
  if (minX >= 68 && maxX <= 95 && maxY <= 50) return true;
  if (minX <= 62 && maxX >= 94 && maxY <= 55) return true;
  return false;
}

function loadZone() {
  try {
    if (fs.existsSync(ZONE_FILE)) {
      const j = JSON.parse(fs.readFileSync(ZONE_FILE, "utf8"));
      if (Array.isArray(j.polygon) && j.polygon.length >= 3) {
        if (!isBadDoorZone(j.polygon)) return j.polygon;
      }
    }
  } catch (_) {}
  const poly = DEFAULT_ZONE.map((p) => ({ ...p }));
  try {
    saveZone(poly);
  } catch (_) {}
  return poly;
}

function saveZone(poly) {
  fs.writeFileSync(
    ZONE_FILE,
    JSON.stringify(
      { cameraId: CAMERA_ID, polygon: poly, updatedAt: new Date().toISOString() },
      null,
      2
    )
  );
}

const peoplePool = new TrackPool("person", {
  maxMissed: 4,
  iouThreshold: 0.08,
  predHorizonSec: 2.2,
  maxTracks: 8,
});
const objectPool = new TrackPool("object", {
  maxMissed: 4,
  iouThreshold: 0.25,
  stickyLabel: true,
  predHorizonSec: 0,
  maxTracks: 12,
});

const LEGACY_INTERVALS = new Set([12, 15, 20]);
// hy4-flash ~30–50s: com inflight=2 quase tudo é descartado no tick de 2s
const MAX_INFLIGHT = Math.max(
  4,
  Number(process.env.TOKENHUB_MAX_INFLIGHT || 4)
);
const FRAME_SCALE_W = Math.max(
  480,
  Number(process.env.TOKENHUB_FRAME_WIDTH || 960)
);

const state = {
  monitoring: false,
  lastAnalysis: null,
  history: [],
  events: [],
  stream: "unknown",
  playHls: PLAY_HLS,
  repubPid: null,
  zone: loadZone(),
  analyzeTimer: null,
  predictTimer: null,
  analyzeBusy: false,
  inflight: new Map(),
  lastError: null,
  intervalSec: Number(process.env.MONITOR_INTERVAL_SEC || 2),
  intervalExplicit: false,
  frameSeq: 0,
  lastFrame: null,
  metrics: {
    firstBoxAt: null,
    monitorStartedAt: null,
    lastCaptureAt: null,
    lastAnalyzeStartedAt: null,
    lastAnalyzeFinishedAt: null,
    lastLagMs: null,
    trackHz: 10,
    started: 0,
    completed: 0,
    discarded: 0,
    discardedBusy: 0,
    discardedStale: 0,
    http429: 0,
    latenciesMs: [],
    windowStartedAt: null,
  },
  zoneLiveHit: false,
  zoneLiveDetail: "",
  allowExtraObjects: process.env.ALLOW_EXTRA_OBJECTS === "1",
};

function pushLatency(ms) {
  const arr = state.metrics.latenciesMs;
  arr.push(ms);
  if (arr.length > 200) arr.splice(0, arr.length - 200);
}

function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

function resolveIntervalSec(requested, explicit) {
  let sec = Number(requested);
  if (!Number.isFinite(sec)) sec = state.intervalSec || 2;
  if (!explicit && LEGACY_INTERVALS.has(sec)) sec = 2;
  return Math.max(2, sec);
}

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
    // downscale → TokenHub mais rápido (hy4-flash ~30–50s em full-HD)
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-rw_timeout",
      "8000000",
      "-user_agent",
      "Mozilla/5.0 (compatible; tencent-behavior-poc/1.2)",
      "-i",
      hlsUrl,
      "-frames:v",
      "1",
      "-vf",
      `scale=${FRAME_SCALE_W}:-2`,
      "-q:v",
      "5",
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
        resolve({ buf, path: out });
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function captureFrame() {
  await checkStream();
  if (!hasFfmpeg()) throw new Error("ffmpeg ausente no runtime");
  const capturedAt = new Date().toISOString();
  const capturedAtMs = Date.now();
  const { buf, path: fpath } = await grabFrameJpeg(state.playHls || PLAY_HLS);
  state.frameSeq += 1;
  const id = `f${capturedAtMs}_${state.frameSeq}`;
  const durable = path.join(SAMPLES, `${id}.jpg`);
  try {
    fs.renameSync(fpath, durable);
  } catch (_) {
    fs.copyFileSync(fpath, durable);
    try {
      fs.unlinkSync(fpath);
    } catch (_) {}
  }
  state.lastFrame = {
    id,
    capturedAt,
    capturedAtMs,
    jpeg: buf,
    path: durable,
  };
  state.metrics.lastCaptureAt = capturedAt;
  return state.lastFrame;
}

async function callTokenHub(b64, zonePoly) {
  const key = process.env.TOKENHUB_API_KEY;
  if (!key) {
    const err = new Error("TOKENHUB_API_KEY ausente (defina no Render Environment)");
    err.status = 401;
    throw err;
  }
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
                "\nPolígono área restrita (porta) em %: " +
                JSON.stringify(zonePoly),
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
  const raw = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      raw?.error?.message || JSON.stringify(raw).slice(0, 300)
    );
    err.status = res.status;
    throw err;
  }
  const content = raw?.choices?.[0]?.message?.content || "";
  return { model, promptId: prompt.id, content, parsed: extractJson(content) };
}

function refreshZoneLive() {
  const people = peoplePool.list();
  const hits = zoneHitsForPeople(people, state.zone);
  state.zoneLiveHit = hits.length > 0;
  state.zoneLiveDetail = hits.length
    ? hits.map((h) => `${h.action || "pessoa"}#${h.trackId}`).join(", ")
    : "";
}

function pushPassageEvent(cross, frame) {
  const direction = cross.direction === "enter" ? "entrada" : "saída";
  const frameId = cross.frameId || frame?.id || null;
  const ev = {
    id: `ev_${Date.now()}_${cross.trackId}`,
    type: cross.direction === "enter" ? "zone_enter" : "zone_exit",
    direction: cross.direction,
    ts: cross.ts,
    detail: `pessoa #${cross.trackId} · ${direction}${cross.action ? ` · ${cross.action}` : ""}`,
    trackId: cross.trackId,
    frameId,
    imageUrl: frameId ? `/api/frames/${frameId}.jpg` : null,
    cx: cross.cx,
    cy: cross.cy,
  };
  state.events.unshift(ev);
  state.events = state.events.slice(0, 50);
  state.history.unshift({
    ts: ev.ts,
    title: direction === "entrada" ? "Porta: ENTRADA" : "Porta: SAÍDA",
    answer: ev.detail,
    people: 1,
    objects: objectPool.list().length,
    zoneHit: cross.direction === "enter",
    frameId: ev.frameId,
    imageUrl: ev.imageUrl,
    eventId: ev.id,
    direction: cross.direction,
  });
  state.history = state.history.slice(0, 50);
}

function applyCrossings(crossings, frame) {
  for (const c of crossings || []) pushPassageEvent(c, frame);
  refreshZoneLive();
}

async function runAnalyzeJob(frame) {
  const t0 = Date.now();
  state.metrics.lastAnalyzeStartedAt = new Date().toISOString();
  state.analyzeBusy = state.inflight.size > 0;
  try {
    const b64 = frame.jpeg.toString("base64");
    const th = await callTokenHub(b64, state.zone);
    const det = normalizeDetections(th.parsed || { summary: th.content });
    if (!state.allowExtraObjects) {
      det.objects = (det.objects || []).filter((o) =>
        OBJECT_KEEP.has(normalizeObjectLabel(o.label))
      );
    }
    const finishedAt = new Date().toISOString();
    const lagMs = Date.now() - frame.capturedAtMs;
    pushLatency(Date.now() - t0);

    const peopleRes = peoplePool.ingest(det.people, {
      frameId: frame.id,
      frameCapturedAtMs: frame.capturedAtMs,
      now: Date.now(),
      zonePoly: state.zone,
    });
    const objRes = objectPool.ingest(det.objects, {
      frameId: frame.id,
      frameCapturedAtMs: frame.capturedAtMs,
      now: Date.now(),
      allowExtraObjects: state.allowExtraObjects,
    });
    peoplePool.prune();
    objectPool.prune();

    if (!peopleRes.applied) {
      state.metrics.discardedStale += 1;
      state.metrics.discarded += 1;
      state.metrics.completed += 1;
      state.metrics.lastAnalyzeFinishedAt = finishedAt;
      state.metrics.lastLagMs = lagMs;
      return { stale: true, frame };
    }

    applyCrossings(peopleRes.crossings, frame);

    const tracksPeople = peoplePool.list();
    const tracksObjects = objectPool.list();
    const geoHits = zoneHitsForPeople(tracksPeople, state.zone);
    det.zoneHit = geoHits.length > 0;
    if (det.zoneHit && !det.zoneDetail) {
      det.zoneDetail = geoHits.map((h) => h.action || "pessoa").join(", ");
    }

    const row = {
      ts: finishedAt,
      model: th.model,
      promptId: th.promptId,
      answer: det.summary || th.content,
      detections: det,
      rawText: th.content,
      frame: {
        id: frame.id,
        capturedAt: frame.capturedAt,
        capturedAtMs: frame.capturedAtMs,
        imageUrl: `/api/frames/${frame.id}.jpg`,
      },
      lagMs,
      tracksAtAnalysis: {
        people: tracksPeople.length,
        objects: tracksObjects.length,
      },
    };

    const prevMs = state.lastAnalysis?.frame?.capturedAtMs || 0;
    if (frame.capturedAtMs >= prevMs) {
      state.lastAnalysis = row;
      state.history.unshift({
        ts: row.ts,
        title: det.zoneHit ? "Zona + cena" : "Cena",
        answer:
          det.summary +
          (det.zoneHit ? ` | ZONA: ${det.zoneDetail || "hit"}` : ""),
        people: tracksPeople.length,
        objects: tracksObjects.length,
        zoneHit: det.zoneHit,
        frameId: frame.id,
        imageUrl: row.frame.imageUrl,
        frameCapturedAt: frame.capturedAt,
      });
      state.history = state.history.slice(0, 50);
    }

    state.lastError = null;
    state.metrics.lastAnalyzeFinishedAt = finishedAt;
    state.metrics.lastLagMs = lagMs;
    state.metrics.completed += 1;
    if (!state.metrics.firstBoxAt && (tracksPeople.length || tracksObjects.length)) {
      state.metrics.firstBoxAt = finishedAt;
    }
    return row;
  } catch (e) {
    if (e.status === 429) state.metrics.http429 += 1;
    state.lastError = String(e.message || e);
    state.metrics.completed += 1;
    pushLatency(Date.now() - t0);
    throw e;
  } finally {
    state.analyzeBusy = state.inflight.size > 1;
  }
}

/** Dispara análise a cada tick sem esperar a anterior (cota MAX_INFLIGHT). */
async function scheduleAnalyzeTick() {
  state.metrics.started += 1;
  if (state.inflight.size >= MAX_INFLIGHT) {
    state.metrics.discarded += 1;
    state.metrics.discardedBusy += 1;
    return { discarded: true, reason: "max_inflight" };
  }
  let frame;
  try {
    frame = await captureFrame();
  } catch (e) {
    state.metrics.discarded += 1;
    state.lastError = String(e.message || e);
    return { discarded: true, reason: "capture_fail" };
  }
  if (state.inflight.size >= MAX_INFLIGHT) {
    state.metrics.discarded += 1;
    state.metrics.discardedBusy += 1;
    return { discarded: true, reason: "max_inflight_after_capture" };
  }
  state.inflight.set(frame.id, { startedAt: Date.now(), frameId: frame.id });
  state.analyzeBusy = true;
  runAnalyzeJob(frame)
    .catch((e) => console.error("[analyze]", e.message || e))
    .finally(() => {
      state.inflight.delete(frame.id);
      state.analyzeBusy = state.inflight.size > 0;
    });
  return { started: true, frameId: frame.id };
}

async function analyzeLiveFrame() {
  // API manual: espera slot e aplica
  const startedWait = Date.now();
  while (state.inflight.size >= MAX_INFLIGHT) {
    if (Date.now() - startedWait > 90000) {
      throw new Error("fila TokenHub saturada");
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const frame = await captureFrame();
  state.metrics.started += 1;
  state.inflight.set(frame.id, { startedAt: Date.now(), frameId: frame.id });
  try {
    return await runAnalyzeJob(frame);
  } finally {
    state.inflight.delete(frame.id);
    state.analyzeBusy = state.inflight.size > 0;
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
    headers: { "User-Agent": "tencent-behavior-poc/1.1" },
  });
  const buf = Buffer.from(await r.arrayBuffer());
  return { ok: r.ok, status: r.status, buf, ctype: r.headers.get("content-type") };
}

function tracksPayload() {
  const now = Date.now();
  const people = peoplePool.list(now);
  const objects = objectPool.list(now);
  refreshZoneLive();
  return {
    ts: new Date(now).toISOString(),
    cameraId: CAMERA_ID,
    people,
    objects,
    zone: state.zone,
    zoneLiveHit: state.zoneLiveHit,
    zoneLiveDetail: state.zoneLiveDetail,
    counts: { people: people.length, objects: objects.length },
    lastFrameId: state.lastAnalysis?.frame?.id || null,
    trackHz: state.metrics.trackHz,
    inflight: state.inflight.size,
  };
}

function metricsPayload() {
  const m = state.metrics;
  return {
    ...m,
    inflight: state.inflight.size,
    maxInflight: MAX_INFLIGHT,
    intervalSec: state.intervalSec,
    intervalExplicit: state.intervalExplicit,
    latencyP50Ms: percentile(m.latenciesMs, 50),
    latencyP95Ms: percentile(m.latenciesMs, 95),
    timeToFirstBoxMs:
      m.firstBoxAt && m.monitorStartedAt
        ? new Date(m.firstBoxAt) - new Date(m.monitorStartedAt)
        : null,
  };
}

function startAnalyzeLoop(intervalSec, opts = {}) {
  const explicit = !!opts.explicit;
  const sec = resolveIntervalSec(intervalSec, explicit || state.intervalExplicit);
  state.intervalSec = sec;
  if (explicit) state.intervalExplicit = true;
  if (state.analyzeTimer) clearInterval(state.analyzeTimer);
  if (state.predictTimer) clearInterval(state.predictTimer);
  state.monitoring = true;
  // limpa fantasmas de sessão anterior
  if (opts.resetTracks !== false) {
    peoplePool.clear();
    objectPool.clear();
  }
  if (isBadDoorZone(state.zone)) {
    state.zone = DEFAULT_ZONE.map((p) => ({ ...p }));
    try {
      saveZone(state.zone);
    } catch (_) {}
  }
  state.metrics.monitorStartedAt =
    state.metrics.monitorStartedAt || new Date().toISOString();
  state.metrics.windowStartedAt = new Date().toISOString();

  scheduleAnalyzeTick().catch(() => {});
  state.analyzeTimer = setInterval(() => {
    scheduleAnalyzeTick().catch(() => {});
  }, sec * 1000);

  state.predictTimer = setInterval(() => {
    const crosses = peoplePool.tickDoor(state.zone, Date.now());
    if (crosses.length) applyCrossings(crosses, state.lastFrame);
    peoplePool.prune();
    objectPool.prune();
    refreshZoneLive();
  }, Math.round(1000 / state.metrics.trackHz));
}

function stopAnalyzeLoop() {
  state.monitoring = false;
  if (state.analyzeTimer) clearInterval(state.analyzeTimer);
  if (state.predictTimer) clearInterval(state.predictTimer);
  state.analyzeTimer = null;
  state.predictTimer = null;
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
        cameraId: CAMERA_ID,
      });
    }

    if (req.method === "GET" && p === "/api/tracks") {
      return json(res, 200, tracksPayload());
    }

    if (req.method === "GET" && p === "/api/metrics") {
      return json(res, 200, metricsPayload());
    }

    if (req.method === "POST" && p === "/api/metrics/reset") {
      state.metrics.started = 0;
      state.metrics.completed = 0;
      state.metrics.discarded = 0;
      state.metrics.discardedBusy = 0;
      state.metrics.discardedStale = 0;
      state.metrics.http429 = 0;
      state.metrics.latenciesMs = [];
      state.metrics.windowStartedAt = new Date().toISOString();
      return json(res, 200, metricsPayload());
    }

    if (req.method === "GET" && p === "/api/status") {
      await checkStream();
      const tracks = tracksPayload();
      const panelNow = new Date().toISOString();
      return json(res, 200, {
        stream: state.stream,
        playHls: clientPlayUrl(req),
        sourceHls: state.playHls || PLAY_HLS,
        cameraId: CAMERA_ID,
        monitoring: state.monitoring,
        intervalSec: state.intervalSec,
        intervalExplicit: state.intervalExplicit,
        analyzeBusy: state.analyzeBusy,
        inflight: state.inflight.size,
        maxInflight: MAX_INFLIGHT,
        lastAnalysis: state.lastAnalysis,
        lastError: state.lastError,
        history: state.history.slice(0, 12),
        events: state.events.slice(0, 12),
        zone: state.zone,
        zoneLiveHit: state.zoneLiveHit,
        zoneLiveDetail: state.zoneLiveDetail,
        tracks,
        model: process.env.TOKENHUB_VISION_MODEL || "hy4-flash",
        panelNow,
        metrics: metricsPayload(),
        stack:
          "CSS + TokenHub hy4-flash (frame 960px, fila 3) + tracks (objetos estáticos) + porta Copa = DOOR_CEILING_ZONE YOLO.",
      });
    }

    if (req.method === "GET" && p.startsWith("/api/frames/")) {
      const name = path.basename(p);
      const file = path.join(SAMPLES, name);
      if (!file.startsWith(SAMPLES) || !fs.existsSync(file)) {
        res.writeHead(404);
        return res.end("not found");
      }
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Cache-Control": "no-store",
      });
      return fs.createReadStream(file).pipe(res);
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
      return json(res, 200, { cameraId: CAMERA_ID, polygon: state.zone });
    }

    if (req.method === "PUT" && p === "/api/zone") {
      const raw = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (Array.isArray(raw.polygon) && raw.polygon.length >= 3) {
        state.zone = raw.polygon.map((pt) => ({
          x: Number(pt.x),
          y: Number(pt.y),
        }));
        saveZone(state.zone);
      }
      return json(res, 200, { cameraId: CAMERA_ID, polygon: state.zone });
    }

    if (req.method === "POST" && p === "/api/monitor/start") {
      const raw = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      ensureRepub();
      await checkStream();
      startAnalyzeLoop(raw.intervalSec || state.intervalSec, {
        explicit: !!raw.explicit,
      });
      return json(res, 200, {
        ok: true,
        stream: state.stream,
        monitoring: true,
        intervalSec: state.intervalSec,
        intervalExplicit: state.intervalExplicit,
      });
    }

    if (req.method === "POST" && p === "/api/monitor/stop") {
      stopAnalyzeLoop();
      return json(res, 200, { ok: true, monitoring: false });
    }

    if (req.method === "POST" && p === "/api/analyze") {
      const row = await analyzeLiveFrame({ waitBusy: true });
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
      // herda 2s; migra 12/15/20 legados automaticamente
      startAnalyzeLoop(state.intervalSec, { explicit: false });
      console.log("AUTO_MONITOR on interval=", state.intervalSec);
    }
    if (!IS_RENDER && process.env.OPEN_BROWSER !== "0") {
      try {
        spawnSync("open", [`http://127.0.0.1:${PORT}`], { stdio: "ignore" });
      } catch (_) {}
    }
  });
});
