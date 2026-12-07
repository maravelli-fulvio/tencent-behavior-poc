/**
 * Rastreador contínuo (TokenHub âncora + motion ao vivo).
 * Postura carrega frame/timestamp; vencida → só #ID.
 * Porta: uma travessia por trajetória (sem flicker).
 */

function iou(a, b) {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  const uni = a.w * a.h + b.w * b.h - inter;
  return uni > 0 ? inter / uni : 0;
}

function center(b) {
  return { cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
}

function pointInPolygon(pt, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.cy !== yj > pt.cy &&
      pt.cx < ((xj - xi) * (pt.cy - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function personCrossesZone(box, polygon) {
  if (!box || !polygon || polygon.length < 3) return false;
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const w = Math.max(0.1, Number(box.w) || 1);
  const h = Math.max(0.1, Number(box.h) || 1);
  const cx = x + w / 2;
  const samples = [
    { cx, cy: y + h * 0.55 },
    { cx, cy: y + h * 0.35 },
    { cx, cy: y + h * 0.75 },
    { cx: x + w * 0.35, cy: y + h * 0.45 },
    { cx: x + w * 0.65, cy: y + h * 0.45 },
  ];
  return samples.some((pt) => pointInPolygon(pt, polygon));
}

const OBJECT_KEEP = new Set(["monitor", "notebook", "cadeira"]);
const ACTION_TTL_MS = 3500;
const CROSS_COOLDOWN_MS = 6000;
const CROSS_STREAK = 6;
const CROSS_MIN_TRAVEL = 8;
const LIVE_ACTIVE_MS = 10000;
const LIVE_GATE_HOLD_MS = 60000;
const LIVE_CONFIRM_MS = 6000;
const LIVE_DROP_MS = 15000;

function normalizeObjectLabel(label) {
  const s = String(label || "objeto").toLowerCase();
  if (s.includes("monitor") || s.includes("tela") || s.includes("screen") || s === "tv")
    return "monitor";
  if (s.includes("notebook") || s.includes("laptop") || s.includes("macbook"))
    return "notebook";
  if (s.includes("cadeira") || s.includes("chair")) return "cadeira";
  if (s.includes("teclado") || s.includes("keyboard")) return "teclado";
  return s.split(/\s+/)[0] || "objeto";
}

function normalizeAction(action) {
  const s = String(action || "")
    .toLowerCase()
    .trim();
  if (!s) return "";
  if (s.includes("and") || s.includes("walk") || s.includes("mov")) return "andando";
  if (s.includes("pe") || s.includes("stand") || s.includes("em_pe") || s === "em pe")
    return "em_pe";
  if (s.includes("sent") || s.includes("sit")) return "sentado";
  if (s.includes("desconhec")) return "desconhecido";
  return s;
}

function isSaneBox(b, kind) {
  const x = Number(b.x);
  const y = Number(b.y);
  const w = Number(b.w);
  const h = Number(b.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return false;
  if (w < 2 || h < 2) return false;
  if (w > 55 || h > 75) return false;
  if (x < -2 || y < -2 || x + w > 102 || y + h > 102) return false;
  const area = w * h;
  if (kind === "object" && area < 10) return false;
  if (kind === "person" && area < 12) return false;
  if (kind === "object" && y < 1 && x < 2 && w < 8) return false;
  if (kind === "object" && y < 1 && h < 8 && w < 8) return false;
  return true;
}

function nms(dets, thr = 0.45) {
  const sorted = [...dets].sort((a, b) => b.w * b.h - a.w * a.h);
  const keep = [];
  for (const d of sorted) {
    if (keep.some((k) => iou(k, d) >= thr)) continue;
    keep.push(d);
  }
  return keep;
}

class TrackPool {
  constructor(kind, opts = {}) {
    this.kind = kind;
    this.tracks = new Map();
    this.nextId = 1;
    this.maxMissed = opts.maxMissed ?? (kind === "person" ? 5 : 5);
    this.iouThreshold = opts.iouThreshold ?? (kind === "person" ? 0.08 : 0.25);
    this.stickyLabel = !!opts.stickyLabel;
    this.lastAppliedFrameMs = 0;
    this.predHorizonSec = opts.predHorizonSec ?? (kind === "person" ? 0.35 : 0);
    this.maxTracks = opts.maxTracks ?? (kind === "person" ? 10 : 12);
    this.positionUpdates = 0;
    this.actionTtlMs = opts.actionTtlMs ?? ACTION_TTL_MS;
    this.lastLiveAt = 0;
    this.lastServerDetAt = 0;
  }

  /** Há navegador com detector local enviando confirmações. */
  browserActive(now = Date.now()) {
    return this.kind === "person" && this.lastLiveAt > 0 && now - this.lastLiveAt < LIVE_ACTIVE_MS;
  }

  /** Alguma fonte de confirmação visual ativa (navegador ou YOLO do servidor). */
  liveActive(now = Date.now()) {
    if (this.kind !== "person") return false;
    const last = Math.max(this.lastLiveAt, this.lastServerDetAt);
    // segura o filtro na troca navegador → YOLO do servidor (sem janela para fantasmas)
    return last > 0 && now - last < LIVE_GATE_HOLD_MS;
  }

  /** Confirmação pelo YOLO do servidor (sem navegador aberto). */
  confirmFromDetector(boxes, now = Date.now()) {
    if (this.kind !== "person") return 0;
    this.lastServerDetAt = now;
    let confirmed = 0;
    for (const t of this.tracks.values()) {
      const hit = (boxes || []).some(
        (b) => iou(t, b) >= 0.15 || this._centerDist(t, b) < Math.max(t.w, t.h, b.w, b.h) * 0.6
      );
      if (hit) {
        t.liveAt = now;
        confirmed += 1;
        continue;
      }
      const since = t.liveAt || t.createdAt || now;
      if (now - since > LIVE_DROP_MS) t.missed = Math.max(t.missed, this.maxMissed + 1);
    }
    return confirmed;
  }

  /**
   * Pessoa do TokenHub só vale se o detector local a confirmou há pouco.
   * Sala vazia / IR noturno: o TokenHub alucina pessoas em cadeiras e na porta.
   */
  isConfirmed(t, now = Date.now()) {
    if (this.kind !== "person" || !this.liveActive(now)) return true;
    return !!t.liveAt && now - t.liveAt <= LIVE_CONFIRM_MS;
  }

  list(now = Date.now()) {
    const out = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      const age = (now - t.updatedAt) / 1000;
      if (this.kind === "object" && age > 50) continue;
      if (this.kind === "person" && age > 25 && t.missed >= 2) continue;
      if (!this.isConfirmed(t, now)) continue;
      out.push(this.toPublic(t, now));
    }
    return out;
  }

  /** Inclui não confirmadas: o navegador precisa delas para tentar casar com o detector. */
  listAll(now = Date.now()) {
    const out = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      const age = (now - t.updatedAt) / 1000;
      if (this.kind === "object" && age > 50) continue;
      if (this.kind === "person" && age > 25 && t.missed >= 2) continue;
      out.push({ ...this.toPublic(t, now), confirmed: this.isConfirmed(t, now) });
    }
    return out;
  }

  _displayAction(t, now) {
    if (this.kind !== "person") return t.action || "";
    const action = normalizeAction(t.action);
    if (!action || action === "desconhecido") return "";
    const at = t.actionAt || 0;
    const age = now - at;
    if (!at || age > this.actionTtlMs) return "";
    // movimento forte invalida "sentado" antigo
    const speed = Math.hypot(t.vx || 0, t.vy || 0);
    if (action === "sentado" && (speed > 4 || t.motionSource === "live" && speed > 2.5)) {
      return "";
    }
    return action;
  }

  toPublic(t, now = Date.now()) {
    const age = Math.max(0, (now - t.updatedAt) / 1000);
    const predSec =
      this.kind === "object" || t.motionSource === "live"
        ? 0
        : Math.min(age, this.predHorizonSec);
    const x = t.x + t.vx * predSec;
    const y = t.y + t.vy * predSec;
    const action = this._displayAction(t, now);
    const actionAgeSec = t.actionAt ? Math.max(0, (now - t.actionAt) / 1000) : null;
    return {
      trackId: t.id,
      kind: this.kind,
      label: t.label,
      action,
      actionRaw: t.action || "",
      actionAt: t.actionAt || null,
      actionFrameId: t.actionFrameId || null,
      actionFrameMs: t.actionFrameMs || null,
      actionAgeSec,
      actionFresh: !!action,
      x: Math.max(0, Math.min(100 - t.w, x)),
      y: Math.max(0, Math.min(100 - t.h, y)),
      w: Math.max(1, Math.min(100, t.w)),
      h: Math.max(1, Math.min(100, t.h)),
      missed: t.missed,
      updatedAt: t.updatedAt,
      ageSec: age,
      sourceFrameId: t.sourceFrameId || null,
      sourceFrameMs: t.sourceFrameMs || null,
      anchorFrameMs: t.anchorFrameMs || t.sourceFrameMs || null,
      insideZone: !!t.insideZone,
      predicted: this.kind === "person" && age > 0.12 && t.motionSource !== "live",
      live: t.motionSource === "live",
      stale: age > 10,
      vx: t.vx,
      vy: t.vy,
    };
  }

  applyLiveMotion(updates, meta = {}) {
    const now = meta.now || Date.now();
    const zonePoly = meta.zonePoly || null;
    const crossings = [];
    if (this.kind !== "person") return { crossings, applied: 0 };

    this.lastLiveAt = now;
    const seen = new Set();
    let applied = 0;
    for (const u of updates || []) {
      const id = Number(u.trackId);
      const t = this.tracks.get(id);
      if (!t) continue;
      if (!isSaneBox(u, "person")) continue;
      seen.add(id);

      const c = center(u);
      const dt = Math.max(0.05, (now - t.updatedAt) / 1000);
      const prevCx = t.lastCx ?? t.x + t.w / 2;
      const prevCy = t.lastCy ?? t.y + t.h / 2;
      const rawVx = (c.cx - prevCx) / dt;
      const rawVy = (c.cy - prevCy) / dt;
      t.vx = Math.max(-35, Math.min(35, t.vx * 0.35 + rawVx * 0.65));
      t.vy = Math.max(-35, Math.min(35, t.vy * 0.35 + rawVy * 0.65));
      t.x = u.x;
      t.y = u.y;
      if (u.w) t.w = t.w * 0.7 + u.w * 0.3;
      if (u.h) {
        const prevH = t.h;
        t.h = t.h * 0.55 + u.h * 0.45;
        // alongou = provavelmente levantou → não mostre sentado vencido
        if (t.h > prevH * 1.18 && normalizeAction(t.action) === "sentado") {
          t.action = "";
          t.actionAt = 0;
        }
      }
      t.lastCx = c.cx;
      t.lastCy = c.cy;
      t.updatedAt = now;
      t.motionSource = "live";
      t.liveAt = now;
      t.missed = 0;
      t.ghostScore = 0;
      this.positionUpdates += 1;
      applied += 1;

      const speed = Math.hypot(t.vx, t.vy);
      if (speed > 3 && normalizeAction(t.action) === "sentado") {
        t.action = "";
        t.actionAt = 0;
      }

      const box = { x: t.x, y: t.y, w: t.w, h: t.h };
      const inside = zonePoly ? personCrossesZone(box, zonePoly) : !!t.insideZone;
      const cross = this._maybeCross(t, inside, now, c, t.sourceFrameId);
      if (cross) crossings.push(cross);
      t.path = (t.path || []).slice(-32);
      t.path.push({ t: now, cx: c.cx, cy: c.cy, inside });
    }

    // nunca confirmada pelo detector local (ou perdida há muito) → remove
    for (const t of this.tracks.values()) {
      if (seen.has(t.id)) continue;
      const since = t.liveAt || t.createdAt || now;
      if (now - since > LIVE_DROP_MS) t.missed = Math.max(t.missed, this.maxMissed + 1);
    }
    return { crossings, applied };
  }

  ingest(detections, meta = {}) {
    const now = meta.now || Date.now();
    const frameId = meta.frameId || null;
    const frameMs = meta.frameCapturedAtMs || 0;
    const zonePoly = meta.zonePoly || null;
    const crossings = [];
    const staleFrame = !!(frameMs && frameMs < this.lastAppliedFrameMs);

    let dets = (detections || [])
      .map((d, i) => ({
        ...d,
        _i: i,
        label:
          this.kind === "object"
            ? normalizeObjectLabel(d.label)
            : d.label || "pessoa",
        action: normalizeAction(d.action),
      }))
      .filter((d) => isSaneBox(d, this.kind === "object" ? "object" : "person"));

    if (this.kind === "object" && !meta.allowExtraObjects) {
      dets = dets.filter((d) => OBJECT_KEEP.has(d.label));
    }
    dets = nms(dets, this.kind === "object" ? 0.4 : 0.35);
    if (dets.length > this.maxTracks) dets = dets.slice(0, this.maxTracks);

    const trackList = [...this.tracks.values()].filter(
      (t) => t.missed <= this.maxMissed + 1
    );
    const usedTracks = new Set();
    const usedDets = new Set();
    const pairs = [];

    for (const t of trackList) {
      const liveBox = { x: t.x, y: t.y, w: t.w, h: t.h };
      for (const d of dets) {
        const score = iou(liveBox, d);
        const dist = this._centerDist(liveBox, d);
        // evita herdar ID de sentado atrás de quem anda: exige proximidade de centro
        const distOk = this.kind === "person" ? dist < 22 : dist < 12;
        const hRatio =
          Math.min(liveBox.h, d.h) / Math.max(liveBox.h, d.h || 1);
        // se alturas muito diferentes e centros afastados, não casa
        if (this.kind === "person" && hRatio < 0.45 && dist > 12) continue;
        if (score >= this.iouThreshold || distOk) {
          pairs.push({
            t,
            d,
            score:
              score +
              (dist < 8 ? 0.25 : 0) +
              (dist < 14 ? 0.08 : 0) +
              (hRatio > 0.7 ? 0.05 : 0),
          });
        }
      }
    }
    pairs.sort((a, b) => b.score - a.score);

    for (const { t, d } of pairs) {
      if (usedTracks.has(t.id) || usedDets.has(d._i)) continue;
      usedTracks.add(t.id);
      usedDets.add(d._i);
      const cross = this._updateFromAnchor(
        t,
        d,
        now,
        frameId,
        frameMs,
        zonePoly,
        staleFrame
      );
      if (cross) crossings.push(cross);
    }

    for (const t of trackList) {
      if (!usedTracks.has(t.id)) t.missed += 1;
    }

    if (!staleFrame) {
      for (const [id, t] of this.tracks) {
        if (t.missed > this.maxMissed) this.tracks.delete(id);
      }

      for (const d of dets) {
        if (usedDets.has(d._i)) continue;
        if (this.kind === "object") {
          let near = false;
          for (const t of this.tracks.values()) {
            if (iou(t, d) >= 0.15 || this._centerDist(t, d) < 10) {
              near = true;
              this._updateFromAnchor(t, d, now, frameId, frameMs, zonePoly, false);
              break;
            }
          }
          if (near) continue;
        }
        while (this.tracks.size >= this.maxTracks) {
          let worstId = null;
          let worstScore = -1;
          for (const [id, t] of this.tracks) {
            const score = t.missed * 1000 + (t.ghostScore || 0) * 200 + (now - t.updatedAt);
            if (score > worstScore) {
              worstScore = score;
              worstId = id;
            }
          }
          if (worstId == null) break;
          this.tracks.delete(worstId);
        }
        const id = this.nextId++;
        const c = center(d);
        const box = { x: d.x, y: d.y, w: d.w, h: d.h };
        const inside = zonePoly ? personCrossesZone(box, zonePoly) : false;
        const action = normalizeAction(d.action);
        this.tracks.set(id, {
          id,
          label: d.label,
          action,
          actionAt: action ? now : 0,
          actionFrameId: action ? frameId : null,
          actionFrameMs: action ? frameMs : 0,
          x: d.x,
          y: d.y,
          w: d.w,
          h: d.h,
          vx: 0,
          vy: 0,
          missed: 0,
          updatedAt: now,
          sourceFrameId: frameId,
          sourceFrameMs: frameMs,
          anchorFrameMs: frameMs,
          lastCx: c.cx,
          lastCy: c.cy,
          insideZone: inside,
          path: [{ t: now, cx: c.cx, cy: c.cy, inside }],
          hits: 1,
          createdAt: now,
          liveAt: 0,
          motionSource: "anchor",
          ghostScore: 0,
          _crossPhase: inside ? "inside" : "outside",
        });
        this.positionUpdates += 1;
      }

      if (frameMs) this.lastAppliedFrameMs = Math.max(this.lastAppliedFrameMs, frameMs);
    }

    return { applied: !staleFrame, staleFrame, crossings };
  }

  tickDoor(zonePoly, now = Date.now()) {
    if (!zonePoly || this.kind !== "person") return [];
    const crossings = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      const pub = this.toPublic(t, now);
      const inside = personCrossesZone(pub, zonePoly);
      const c = center(pub);
      const cross = this._maybeCross(t, inside, now, c, null);
      if (cross) crossings.push(cross);
      t.path = (t.path || []).slice(-32);
      t.path.push({ t: now, cx: c.cx, cy: c.cy, inside });
    }
    return crossings;
  }

  _centerDist(a, b) {
    const ca = center(a);
    const cb = center(b);
    return Math.hypot(ca.cx - cb.cx, ca.cy - cb.cy);
  }

  _setAction(t, action, now, frameId, frameMs) {
    const a = normalizeAction(action);
    if (!a) return;
    // resposta atrasada não sobrescreve postura mais nova
    if (t.actionFrameMs && frameMs && frameMs < t.actionFrameMs) return;
    if (t.actionAt && now < t.actionAt) return;
    t.action = a;
    t.actionAt = now;
    t.actionFrameId = frameId || t.actionFrameId || null;
    t.actionFrameMs = frameMs || t.actionFrameMs || 0;
  }

  _updateFromAnchor(t, d, now, frameId, frameMs, zonePoly, staleFrame) {
    const c = center(d);

    if (!this.stickyLabel || !t.label) t.label = d.label;
    else if (d.label && OBJECT_KEEP.has(d.label)) t.label = d.label;

    t.sourceFrameId = frameId || t.sourceFrameId;
    t.sourceFrameMs = frameMs || t.sourceFrameMs;
    t.hits = (t.hits || 1) + 1;
    t.missed = 0;
    t.ghostScore = 0;

    if (staleFrame) {
      // atrasado: NÃO atualiza postura nem geometria
      return null;
    }

    // postura só do frame atual (com ID + timestamp de origem)
    if (d.action) this._setAction(t, d.action, now, frameId, frameMs);

    if (this.kind === "object") {
      const jump = Math.hypot(c.cx - (t.lastCx ?? c.cx), c.cy - (t.lastCy ?? c.cy));
      if (jump > 22) {
        t.updatedAt = now;
        t.anchorFrameMs = frameMs;
        return null;
      }
      t.vx = 0;
      t.vy = 0;
      t.x = t.x * 0.4 + d.x * 0.6;
      t.y = t.y * 0.4 + d.y * 0.6;
      t.w = t.w * 0.45 + d.w * 0.55;
      t.h = t.h * 0.45 + d.h * 0.55;
      t.motionSource = "anchor";
    } else {
      const liveNewer =
        t.motionSource === "live" &&
        t.updatedAt > (frameMs || 0) + 200 &&
        Math.hypot((t.lastCx || 0) - c.cx, (t.lastCy || 0) - c.cy) < 28;

      if (liveNewer) {
        t.w = t.w * 0.55 + d.w * 0.45;
        t.h = t.h * 0.35 + d.h * 0.65; // altura acompanha levantar
        t.x = t.x * 0.85 + d.x * 0.15;
        t.y = t.y * 0.85 + d.y * 0.15;
      } else {
        const dt = Math.max(0.08, (now - t.updatedAt) / 1000);
        const prevCx = t.lastCx ?? t.x + t.w / 2;
        const prevCy = t.lastCy ?? t.y + t.h / 2;
        const rawVx = (c.cx - prevCx) / dt;
        const rawVy = (c.cy - prevCy) / dt;
        t.vx = Math.max(-25, Math.min(25, t.vx * 0.4 + rawVx * 0.6));
        t.vy = Math.max(-25, Math.min(25, t.vy * 0.4 + rawVy * 0.6));
        t.x = d.x;
        t.y = d.y;
        t.w = d.w;
        t.h = d.h;
        t.lastCx = c.cx;
        t.lastCy = c.cy;
        t.motionSource = "anchor";
      }
    }

    t.lastCx = t.lastCx ?? c.cx;
    t.lastCy = t.lastCy ?? c.cy;
    t.updatedAt = now;
    t.anchorFrameMs = frameMs;
    this.positionUpdates += 1;

    const box = { x: t.x, y: t.y, w: t.w, h: t.h };
    const inside = zonePoly ? personCrossesZone(box, zonePoly) : !!t.insideZone;
    const cross = this._maybeCross(t, inside, now, center(box), frameId);
    t.path = (t.path || []).slice(-32);
    t.path.push({ t: now, cx: t.lastCx, cy: t.lastCy, inside });
    return cross;
  }

  _maybeCross(t, inside, now, c, frameId) {
    if (this.kind !== "person") {
      t.insideZone = inside;
      return null;
    }

    if (!this.isConfirmed(t, now)) {
      t.insideZone = inside;
      t._crossPhase = inside ? "inside" : "outside";
      t._zoneStreak = { inside, n: 0 };
      return null;
    }

    t._zoneStreak = t._zoneStreak || { inside: !!t.insideZone, n: 0 };
    if (inside === t._zoneStreak.inside) t._zoneStreak.n += 1;
    else t._zoneStreak = { inside, n: 1 };
    if (t._zoneStreak.n < CROSS_STREAK) return null;

    const phase = t._crossPhase || (t.insideZone ? "inside" : "outside");
    // só dispara na transição confirmada outside→inside (enter) ou inside→outside (exit)
    const wantEnter = !t.insideZone && inside && phase === "outside";
    const wantExit = t.insideZone && !inside && phase === "inside";
    if (!wantEnter && !wantExit) {
      // sincroniza estado sem evento (ex.: bootstrap)
      if (t._zoneStreak.n >= CROSS_STREAK) {
        t.insideZone = inside;
        t._crossPhase = inside ? "inside" : "outside";
      }
      return null;
    }

    if (t._lastCrossAt && now - t._lastCrossAt < CROSS_COOLDOWN_MS) {
      t.insideZone = inside;
      return null;
    }

    const path = t.path || [];
    if (path.length < 6) {
      t.insideZone = inside;
      return null;
    }
    const first = path[Math.max(0, path.length - 16)];
    const last = path[path.length - 1];
    const travel = Math.hypot(last.cx - first.cx, last.cy - first.cy);
    if (travel < CROSS_MIN_TRAVEL) {
      // oscilação na borda — atualiza estado visual sem evento
      return null;
    }

    // exige que a trajetória tenha amostras dos dois lados
    const outs = path.filter((p) => !p.inside).length;
    const inns = path.filter((p) => p.inside).length;
    if (outs < 2 || inns < 2) return null;

    const direction = wantEnter ? "enter" : "exit";
    t.insideZone = inside;
    t._crossPhase = inside ? "inside" : "outside";
    t._lastCrossAt = now;

    const action = this._displayAction(t, now);
    return {
      trackId: t.id,
      direction,
      ts: new Date(now).toISOString(),
      cx: c.cx,
      cy: c.cy,
      action,
      frameId: frameId || t.sourceFrameId || null,
    };
  }

  prune() {
    for (const [id, t] of this.tracks) {
      if (t.missed > this.maxMissed) this.tracks.delete(id);
    }
  }

  clear() {
    this.tracks.clear();
    this.lastAppliedFrameMs = 0;
  }
}

function zoneHitsForPeople(people, zonePoly) {
  const hits = [];
  for (const p of people || []) {
    if (personCrossesZone(p, zonePoly)) hits.push(p);
  }
  return hits;
}

module.exports = {
  TrackPool,
  iou,
  center,
  pointInPolygon,
  personCrossesZone,
  zoneHitsForPeople,
  normalizeObjectLabel,
  normalizeAction,
  OBJECT_KEEP,
  isSaneBox,
  nms,
  ACTION_TTL_MS,
};
