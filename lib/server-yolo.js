/**
 * YOLOv8n no servidor: confirma pessoas do TokenHub quando nenhum navegador
 * está enviando confirmações do detector local (painel fechado / madrugada).
 */
const path = require("path");
const { spawn } = require("child_process");

const SIZE = 640;
const SRC_W = 640;
const SRC_H = 360;
const PAD_Y = (SIZE - SRC_H) / 2;
const MIN_SCORE = 0.45;
const NIGHT_MIN_SCORE = 0.55;
const NIGHT_CHROMA = 6;
const MODEL = path.join(__dirname, "..", "public", "models", "yolov8n.onnx");

let ort = null;
let session = null;
let loadError = null;
let busy = false;
const stats = { runs: 0, lastMs: 0, lastPersons: 0, night: false, chroma: null, error: null };

async function ensureSession() {
  if (session || loadError) return session;
  try {
    ort = require("onnxruntime-node");
    session = await ort.InferenceSession.create(MODEL, {
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      graphOptimizationLevel: "all",
    });
  } catch (e) {
    loadError = e;
    stats.error = String(e.message || e);
  }
  return session;
}

function decodeLetterbox(jpeg) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vf",
        `scale=${SRC_W}:${SRC_H},pad=${SIZE}:${SIZE}:0:${PAD_Y}:color=0x727272`,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const chunks = [];
    let err = "";
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => (err += d.toString()));
    const t = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch (_) {}
      reject(new Error("ffmpeg decode timeout"));
    }, 8000);
    child.on("close", (code) => {
      clearTimeout(t);
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length !== SIZE * SIZE * 3) {
        return reject(new Error(err.trim() || `ffmpeg decode exit ${code}`));
      }
      resolve(buf);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(jpeg);
  });
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const uni = a.w * a.h + b.w * b.h - inter;
  return uni > 0 ? inter / uni : 0;
}

/** Pessoas no frame (caixas em % do vídeo). null = detector indisponível/ocupado. */
async function detectPeople(jpeg) {
  if (busy) return null;
  busy = true;
  const t0 = Date.now();
  try {
    if (!(await ensureSession())) return null;
    const rgb = await decodeLetterbox(jpeg);
    const n = SIZE * SIZE;
    const f = new Float32Array(3 * n);
    let chroma = 0;
    let cnt = 0;
    for (let p = 0, q = 0; p < n; p++, q += 3) {
      const r = rgb[q];
      const g = rgb[q + 1];
      const b = rgb[q + 2];
      f[p] = r / 255;
      f[n + p] = g / 255;
      f[2 * n + p] = b / 255;
      const y = (p / SIZE) | 0;
      if ((p & 63) === 0 && y >= PAD_Y && y < PAD_Y + SRC_H) {
        chroma += Math.abs(r - g) + Math.abs(g - b);
        cnt++;
      }
    }
    const avgChroma = chroma / Math.max(1, cnt);
    const night = avgChroma < NIGHT_CHROMA;
    const minScore = night ? NIGHT_MIN_SCORE : MIN_SCORE;
    const out = await session.run({ images: new ort.Tensor("float32", f, [1, 3, SIZE, SIZE]) });
    const o = out.output0;
    const data = o.data;
    const N = o.dims[2];
    const cands = [];
    for (let j = 0; j < N; j++) {
      const score = data[4 * N + j];
      if (score < minScore) continue;
      const cx = data[j];
      const cy = data[N + j];
      const w = data[2 * N + j];
      const h = data[3 * N + j];
      const box = {
        x: ((cx - w / 2) / SRC_W) * 100,
        y: ((cy - h / 2 - PAD_Y) / SRC_H) * 100,
        w: (w / SRC_W) * 100,
        h: (h / SRC_H) * 100,
        score,
      };
      if (box.w < 0.8 || box.h < 2) continue;
      cands.push(box);
    }
    cands.sort((a, b) => b.score - a.score);
    const people = [];
    for (const c of cands) {
      if (people.some((p) => iou(p, c) > 0.5)) continue;
      people.push(c);
    }
    stats.runs += 1;
    stats.lastMs = Date.now() - t0;
    stats.lastPersons = people.length;
    stats.night = night;
    stats.chroma = Math.round(avgChroma * 10) / 10;
    stats.error = null;
    return { people, night };
  } catch (e) {
    stats.error = String(e.message || e);
    return null;
  } finally {
    busy = false;
  }
}

module.exports = { detectPeople, stats };
