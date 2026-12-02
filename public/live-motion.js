/**
 * Rastreador local no <video>: atualiza caixas entre respostas TokenHub.
 * Template match em escala reduzida (sem rebobinar para âncoras atrasadas).
 */
(function (global) {
  const WORK_W = 320;

  function toGray(imageData) {
    const { data, width, height } = imageData;
    const g = new Float32Array(width * height);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      g[p] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    }
    return { g, w: width, h: height };
  }

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function extractPatch(gray, x, y, pw, ph) {
    const out = new Float32Array(pw * ph);
    let mean = 0;
    for (let j = 0; j < ph; j++) {
      for (let i = 0; i < pw; i++) {
        const sx = clamp(x + i, 0, gray.w - 1);
        const sy = clamp(y + j, 0, gray.h - 1);
        const v = gray.g[sy * gray.w + sx];
        out[j * pw + i] = v;
        mean += v;
      }
    }
    mean /= pw * ph || 1;
    let varSum = 0;
    for (let k = 0; k < out.length; k++) {
      out[k] -= mean;
      varSum += out[k] * out[k];
    }
    return { patch: out, energy: Math.sqrt(varSum / (out.length || 1)), mean };
  }

  function scoreAt(gray, patch, energy, x, y, pw, ph) {
    if (energy < 4) return -1e9;
    let dot = 0;
    let mean = 0;
    const n = pw * ph;
    const vals = new Float32Array(n);
    for (let j = 0; j < ph; j++) {
      for (let i = 0; i < pw; i++) {
        const sx = x + i;
        const sy = y + j;
        if (sx < 0 || sy < 0 || sx >= gray.w || sy >= gray.h) return -1e9;
        const v = gray.g[sy * gray.w + sx];
        vals[j * pw + i] = v;
        mean += v;
      }
    }
    mean /= n;
    let e2 = 0;
    for (let k = 0; k < n; k++) {
      const d = vals[k] - mean;
      vals[k] = d;
      e2 += d * d;
      dot += d * patch[k];
    }
    const denom = Math.sqrt(e2) * energy * n;
    return denom > 1e-3 ? dot / (Math.sqrt(e2) * energy) : -1e9;
  }

  function search(gray, prevGray, boxPx, searchRad) {
    const pw = Math.max(8, Math.round(boxPx.w * 0.7));
    const ph = Math.max(10, Math.round(boxPx.h * 0.7));
    const ox = Math.round(boxPx.x + (boxPx.w - pw) / 2);
    const oy = Math.round(boxPx.y + (boxPx.h - ph) / 2);
    const { patch, energy } = extractPatch(prevGray, ox, oy, pw, ph);
    if (energy < 3.5) return null;

    let best = -1e9;
    let bestX = ox;
    let bestY = oy;
    const step = searchRad > 18 ? 2 : 1;
    for (let dy = -searchRad; dy <= searchRad; dy += step) {
      for (let dx = -searchRad; dx <= searchRad; dx += step) {
        const x = ox + dx;
        const y = oy + dy;
        const s = scoreAt(gray, patch, energy, x, y, pw, ph);
        if (s > best) {
          best = s;
          bestX = x;
          bestY = y;
        }
      }
    }
    if (best < 0.22) return null;
    return {
      x: bestX - (boxPx.w - pw) / 2,
      y: bestY - (boxPx.h - ph) / 2,
      score: best,
    };
  }

  const LOCAL_ID_BASE = 90000;
  const LOCAL_MAX_MISSES = 8;
  const LOCAL_MAX_AGE_MS = 3000;
  const SERVER_BOX_FRESH_MS = 1500;
  const SERVER_TRACK_HOLD_MS = 6000;
  const LOCAL_DET_GRACE_MS = 1500;
  const LOCAL_HOLD_MS = 5000;
  const MAX_DRIFT_PCT = 5;

  function boxIoU(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
  }

  /** Distância entre centros normalizada pela maior dimensão (0 = mesmo centro). */
  function centerNear(a, b) {
    const d = Math.hypot(
      a.x + a.w / 2 - (b.x + b.w / 2),
      a.y + a.h / 2 - (b.y + b.h / 2)
    );
    const scale = Math.max(a.w, a.h, b.w, b.h, 1);
    return d / scale;
  }

  // Mesma pessoa se a caixa sobrepõe ou se o centro está dentro de ~half corpo.
  // Sem isso, a caixa do TokenHub (2–6 s atrás) não casa com a pessoa que andou
  // e o detector cria uma segunda caixa por cima.
  function samePerson(a, b) {
    return boxIoU(a, b) >= 0.2 || centerNear(a, b) <= 0.5;
  }

  // Casamento detecção → track. Caixa local é estrita: duas pessoas lado a lado
  // não podem puxar a mesma caixa (senão viram "uma caixa grande para as 2").
  // Caixa do servidor (atrasada) mantém margem maior.
  function matchesTrack(t, b) {
    const lim = t.origin === "local" ? 0.3 : 0.5;
    return boxIoU(t, b) >= 0.25 || centerNear(t, b) <= lim;
  }

  class LiveMotionTracker {
    constructor() {
      this.canvas = document.createElement("canvas");
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      this.prevGray = null;
      this.workH = 0;
      this.lastTs = 0;
      this.local = new Map();
      this.updates = 0;
      this.lastUpdateTs = 0;
      this.nextLocalId = LOCAL_ID_BASE;
      this.detectorReady = false;
    }

    /**
     * Caixa vinda do detector local (pessoa que o TokenHub ainda não listou).
     * box em % do vídeo. Vive só no navegador até o template perder o alvo.
     */
    addLocal(box) {
      const id = this.nextLocalId++;
      this.local.set(id, {
        trackId: id,
        origin: "local",
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        action: "",
        label: "pessoa",
        anchorMs: 0,
        updatedAt: Date.now(),
        detAt: Date.now(),
        live: true,
        misses: 0,
      });
      return id;
    }

    /**
     * Detector local (≈4 Hz): casa cada caixa detectada com um track existente
     * (servidor ou local) e puxa a posição/tamanho em direção à detecção.
     * Sem casamento → nova caixa local. Isso faz a caixa seguir a pessoa de
     * verdade, sem depender da análise TokenHub.
     * boxes: [{x,y,w,h}] em % do vídeo.
     */
    applyDetections(boxes, now) {
      const claimed = new Set();
      const pending = [];

      // Abraço/encosto: uma detecção larga que engole o centro de 2+ caixas já
      // rastreadas é "duas pessoas grudadas". Não deixa virar uma caixa só: as
      // caixas ficam separadas, seguidas pelo template, e a detecção é descartada.
      const known = [...this.local.values()].filter(
        (t) => t.detAt && now - t.detAt <= 4000
      );
      boxes = boxes.filter((b) => {
        const inside = known.filter((t) => {
          const cx = t.x + t.w / 2;
          const cy = t.y + t.h / 2;
          return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;
        });
        if (inside.length < 2) return true;
        const maxW = Math.max(...inside.map((t) => t.w));
        if (b.w <= maxW * 1.25) return true;
        for (const t of inside) {
          t.detAt = now;
          t.updatedAt = now;
        }
        return false;
      });

      for (const b of boxes) {
        let best = null;
        let bestScore = -1;
        for (const t of this.local.values()) {
          if (claimed.has(t.trackId)) continue;
          if (!matchesTrack(t, b)) continue;
          // prioriza sobreposição; empate desempata pelo centro mais próximo
          const score = boxIoU(t, b) - centerNear(t, b) * 0.1;
          if (score > bestScore) {
            bestScore = score;
            best = t;
          }
        }
        if (best) {
          claimed.add(best.trackId);
          // suavização adaptativa: parado = suave (sem tremor); andando = acompanha rápido
          const move = Math.hypot(
            b.x + b.w / 2 - (best.x + best.w / 2),
            b.y + b.h / 2 - (best.y + best.h / 2)
          );
          const ALPHA = Math.max(0.35, Math.min(0.85, 0.35 + move * 0.12));
          best.x = best.x * (1 - ALPHA) + b.x * ALPHA;
          best.y = best.y * (1 - ALPHA) + b.y * ALPHA;
          best.w = best.w * (1 - ALPHA) + b.w * ALPHA;
          best.h = best.h * (1 - ALPHA) + b.h * ALPHA;
          // âncora: o template só pode se afastar pouco desta posição até a próxima detecção
          best.detX = best.x;
          best.detY = best.y;
          best.live = true;
          best.misses = 0;
          best.updatedAt = now;
          best.detAt = now;
        } else {
          pending.push(b);
        }
      }
      let added = 0;
      for (const b of pending) {
        let overlaps = false;
        for (const t of this.local.values()) {
          // só bloqueia duplicata real; pessoa nova ao lado de outra ganha caixa própria
          const lim = t.origin === "local" ? 0.25 : 0.4;
          if (boxIoU(t, b) >= 0.3 || centerNear(t, b) <= lim) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) continue;
        this.addLocal(b);
        added += 1;
      }
      return { matched: claimed.size, added };
    }

    syncFromServer(people, serverTs) {
      const seen = new Set();
      for (const p of people || []) {
        const id = Number(p.trackId);
        if (!Number.isFinite(id)) continue;
        seen.add(id);
        const cur = this.local.get(id);
        const anchorMs = p.anchorFrameMs || p.sourceFrameMs || 0;
        if (!cur) {
          this.local.set(id, {
            trackId: id,
            origin: "server",
            x: p.x,
            y: p.y,
            w: p.w,
            h: p.h,
            action: p.action || "",
            label: p.label || "pessoa",
            anchorMs,
            updatedAt: Date.now(),
            live: false,
            srvX: p.x + p.w / 2,
            srvY: p.y + p.h / 2,
            stable: 0,
            serverAt: Date.now(),
          });
          continue;
        }
        // âncora nova e mais recente: corrige tamanho/ação; posição só se motion frouxo
        if (anchorMs > (cur.anchorMs || 0)) {
          // pessoa parada: o servidor repete a mesma posição → caixa confiável mesmo sem o detector
          const sx = p.x + p.w / 2;
          const sy = p.y + p.h / 2;
          const sd = Math.hypot(sx - (cur.srvX ?? sx), sy - (cur.srvY ?? sy));
          cur.stable = sd <= 2.5 ? (cur.stable || 0) + 1 : 0;
          cur.srvX = sx;
          cur.srvY = sy;
          cur.serverAt = Date.now();
          // postura só se o servidor marcar como fresca
          if (p.actionFresh !== false && p.action) cur.action = p.action;
          else if (p.actionFresh === false) cur.action = "";
          cur.label = p.label || cur.label;
          cur.w = p.w;
          cur.h = Math.max(cur.h * 0.4 + p.h * 0.6, p.h * 0.85);
          cur.anchorMs = anchorMs;
          const dist = Math.hypot(
            cur.x + cur.w / 2 - (p.x + p.w / 2),
            cur.y + cur.h / 2 - (p.y + p.h / 2)
          );
          if (!cur.live || dist > 22) {
            cur.x = p.x;
            cur.y = p.y;
            cur.live = false;
          } else {
            cur.x = cur.x * 0.8 + p.x * 0.2;
            cur.y = cur.y * 0.8 + p.y * 0.2;
          }
          cur.updatedAt = Date.now();
        } else if (anchorMs && anchorMs < (cur.anchorMs || 0)) {
          // TokenHub atrasado: nunca rebobina postura/posição
        } else if (p.actionFresh !== false && p.action) {
          cur.action = p.action;
        }
      }
      // só remove tracks do servidor; caixas locais morrem por perda de alvo/idade
      for (const [id, t] of [...this.local.entries()]) {
        if (t.origin !== "local" && !seen.has(id)) this.local.delete(id);
      }
    }

    tick(video) {
      if (!video || video.readyState < 2 || video.videoWidth < 16) return [];
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const workW = WORK_W;
      const workH = Math.max(1, Math.round((vh / vw) * workW));
      if (this.canvas.width !== workW || this.canvas.height !== workH) {
        this.canvas.width = workW;
        this.canvas.height = workH;
        this.prevGray = null;
      }
      this.ctx.drawImage(video, 0, 0, workW, workH);
      const gray = toGray(this.ctx.getImageData(0, 0, workW, workH));
      const now = Date.now();
      const dt = this.lastTs ? (now - this.lastTs) / 1000 : 0.1;
      this.lastTs = now;

      const moved = [];
      if (!this.prevGray || this.prevGray.w !== gray.w) {
        this.prevGray = gray;
        return moved;
      }

      const sx = workW / 100;
      const sy = workH / 100;
      const searchRad = clamp(Math.round(10 + dt * 40), 8, 28);

      for (const t of this.local.values()) {
        const boxPx = {
          x: t.x * sx,
          y: t.y * sy,
          w: Math.max(6, t.w * sx),
          h: Math.max(8, t.h * sy),
        };
        const movedTo = search(gray, this.prevGray, boxPx, searchRad);
        const isLocal = t.origin === "local";
        if (!movedTo) {
          if (isLocal) t.misses = (t.misses || 0) + 1;
          continue;
        }
        const nx = (movedTo.x / sx);
        const ny = (movedTo.y / sy);
        const jump = Math.hypot(nx - t.x, ny - t.y);
        // deriva limitada: passo pequeno por frame e distância total desde a última detecção
        const driftFromDet =
          t.detX !== undefined ? Math.hypot(nx - t.detX, ny - t.detY) : 0;
        if (jump > 6 || driftFromDet > MAX_DRIFT_PCT) {
          if (isLocal) t.misses = (t.misses || 0) + 1;
          continue;
        }
        // suaviza o template e ignora tremor de subpixel (caixa não "treme" parada)
        const DEAD = 0.12;
        const tx = clamp(nx, 0, 100 - t.w);
        const ty = clamp(ny, 0, 100 - t.h);
        if (Math.abs(tx - t.x) > DEAD) t.x = t.x * 0.6 + tx * 0.4;
        if (Math.abs(ty - t.y) > DEAD) t.y = t.y * 0.6 + ty * 0.4;
        t.live = true;
        t.misses = 0;
        t.trackedAt = now;
        t.updatedAt = now;
        this.updates += 1;
        this.lastUpdateTs = now;
        moved.push({
          trackId: t.trackId,
          origin: t.origin,
          x: t.x,
          y: t.y,
          w: t.w,
          h: t.h,
          action: t.action,
        });
      }

      // caixas locais: some quando perde o alvo ou fica velha sem atualização
      // Caixa local só vive se a detecção ainda a confirma: sem isso o template
      // arrasta a caixa para uma cadeira/monitor parecido e ela vira fantasma.
      for (const [id, t] of [...this.local.entries()]) {
        if (t.origin !== "local") continue;
        // pessoa sentada some do detector por instantes: se o template ainda a segue
        // (e a deriva é limitada à última detecção), segura a caixa até LOCAL_HOLD_MS
        const stillTracked =
          t.trackedAt &&
          now - t.trackedAt <= 1000 &&
          now - (t.detAt || 0) <= LOCAL_HOLD_MS;
        if (
          t.misses > LOCAL_MAX_MISSES ||
          now - t.updatedAt > LOCAL_MAX_AGE_MS ||
          (now - (t.detAt || 0) > LOCAL_DET_GRACE_MS && !stillTracked)
        ) {
          this.local.delete(id);
        }
      }

      // duas caixas locais no mesmo corpo: fica só a mais antiga
      const locals = [...this.local.values()]
        .filter((t) => t.origin === "local")
        .sort((a, b) => a.trackId - b.trackId);
      for (let i = 0; i < locals.length; i++) {
        for (let j = i + 1; j < locals.length; j++) {
          if (!this.local.has(locals[j].trackId)) continue;
          if (boxIoU(locals[i], locals[j]) >= 0.6) this.local.delete(locals[j].trackId);
        }
      }

      this.prevGray = gray;
      return moved;
    }

    list() {
      // Caixa do servidor (TokenHub): mostra se uma detecção a confirmou nos
      // últimos 1,5 s, ou se o template ainda a segue (ruiva parada) até 6 s
      // desde a última detecção. Assim ela não some do nada.
      const nowMs = Date.now();
      const shown = [...this.local.values()].filter(
        (t) =>
          // detector local ainda carregando (ou indisponível): mostra o que o TokenHub lista
          !this.detectorReady ||
          t.origin === "local" ||
          (t.detAt && nowMs - t.detAt <= SERVER_BOX_FRESH_MS) ||
          (t.trackedAt &&
            nowMs - t.trackedAt <= 1000 &&
            t.detAt &&
            nowMs - t.detAt <= SERVER_TRACK_HOLD_MS) ||
          // pessoa parada: posição estável em 3+ análises seguidas e servidor ainda a lista
          // (e só se o detector já a confirmou há pouco: sem isso é alucinação do TokenHub)
          ((t.stable || 0) >= 2 &&
            t.serverAt &&
            nowMs - t.serverAt <= 4500 &&
            t.detAt &&
            nowMs - t.detAt <= 20000)
      );
      return shown.map((t) => ({
        trackId: t.trackId,
        local: t.origin === "local",
        kind: "person",
        label: t.label,
        action: t.action,
        x: t.x,
        y: t.y,
        w: t.w,
        h: t.h,
        live: !!t.live,
        predicted: !t.live,
        ageSec: Math.max(0, (Date.now() - t.updatedAt) / 1000),
        stale: Date.now() - t.updatedAt > 10000,
      }));
    }

    clear() {
      this.local.clear();
      this.prevGray = null;
    }

    effectiveHz(windowMs = 5000) {
      // aproximação: updates / janela — contador monotônico externo no monitor
      return this.updates;
    }
  }

  global.LiveMotionTracker = LiveMotionTracker;
})(window);
