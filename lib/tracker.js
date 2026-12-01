/**
 * Rastreador contínuo + porta (referência YOLO / DOOR_CEILING_ZONE).
 * Objetos são estáticos (sem velocidade). Respostas atrasadas não rebobinam.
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

/** YOLO Live: corpo cruza a porta (visão alta). */
function personCrossesZone(box, polygon) {
  if (!box || !polygon || polygon.length < 3) return false;
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const w = Math.max(0.1, Number(box.w) || 1);
  const h = Math.max(0.1, Number(box.h) || 1);
  const cx = x + w / 2;
  const samples = [
    { cx, cy: y + h },
    { cx, cy: y + h * 0.75 },
    { cx, cy: y + h * 0.5 },
    { cx, cy: y + h * 0.28 },
    { cx: x + w * 0.3, cy: y + h * 0.4 },
    { cx: x + w * 0.7, cy: y + h * 0.4 },
  ];
  return samples.some((pt) => pointInPolygon(pt, polygon));
}

const OBJECT_KEEP = new Set(["monitor", "notebook", "cadeira"]);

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

function isSaneBox(b, kind) {
  const x = Number(b.x);
  const y = Number(b.y);
  const w = Number(b.w);
  const h = Number(b.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return false;
  if (w < 2 || h < 2) return false;
  if (w > 55 || h > 70) return false;
  if (x < -2 || y < -2 || x + w > 102 || y + h > 102) return false;
  const area = w * h;
  if (kind === "object" && area < 8) return false;
  if (kind === "person" && area < 20) return false;
  // canto superior vazio (letterbox / alucinação)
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
    this.maxMissed = opts.maxMissed ?? (kind === "person" ? 4 : 4);
    this.iouThreshold = opts.iouThreshold ?? (kind === "person" ? 0.08 : 0.25);
    this.stickyLabel = !!opts.stickyLabel;
    this.lastAppliedFrameMs = 0;
    this.predHorizonSec = opts.predHorizonSec ?? (kind === "person" ? 2.2 : 0);
    this.maxTracks = opts.maxTracks ?? (kind === "person" ? 8 : 12);
  }

  list(now = Date.now()) {
    const out = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      // não desenha fantasma: objeto/pessoa sem refresh recente
      const age = (now - t.updatedAt) / 1000;
      if (this.kind === "object" && age > 45) continue;
      if (this.kind === "person" && age > 55 && t.missed >= 2) continue;
      out.push(this.toPublic(t, now));
    }
    return out;
  }

  toPublic(t, now = Date.now()) {
    const age = Math.max(0, (now - t.updatedAt) / 1000);
    // objetos: zero predição (não voam)
    const predSec =
      this.kind === "object" ? 0 : Math.min(age, this.predHorizonSec);
    const x = t.x + t.vx * predSec;
    const y = t.y + t.vy * predSec;
    return {
      trackId: t.id,
      kind: this.kind,
      label: t.label,
      action: t.action || "",
      x: Math.max(0, Math.min(100 - t.w, x)),
      y: Math.max(0, Math.min(100 - t.h, y)),
      w: Math.max(1, Math.min(100, t.w)),
      h: Math.max(1, Math.min(100, t.h)),
      missed: t.missed,
      updatedAt: t.updatedAt,
      ageSec: age,
      sourceFrameId: t.sourceFrameId || null,
      sourceFrameMs: t.sourceFrameMs || null,
      insideZone: !!t.insideZone,
      predicted: this.kind === "person" && age > 0.08,
      stale: age > 8,
      vx: t.vx,
      vy: t.vy,
    };
  }

  ingest(detections, meta = {}) {
    const now = meta.now || Date.now();
    const frameId = meta.frameId || null;
    const frameMs = meta.frameCapturedAtMs || 0;
    const zonePoly = meta.zonePoly || null;
    const crossings = [];

    if (frameMs && frameMs < this.lastAppliedFrameMs) {
      return { applied: false, reason: "stale_frame", crossings };
    }

    let dets = (detections || [])
      .map((d, i) => ({
        ...d,
        _i: i,
        label:
          this.kind === "object"
            ? normalizeObjectLabel(d.label)
            : d.label || "pessoa",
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
      for (const d of dets) {
        const score = iou(t, d);
        const dist = this._centerDist(t, d);
        // pessoas: VLM varia muito o box (sentado↔em_pé) — casa por centro
        const distOk =
          this.kind === "person" ? dist < 28 : dist < 12;
        if (score >= this.iouThreshold || distOk) {
          pairs.push({
            t,
            d,
            score: score + (dist < 8 ? 0.2 : 0) + (dist < 16 ? 0.05 : 0),
          });
        }
      }
    }
    pairs.sort((a, b) => b.score - a.score);

    for (const { t, d } of pairs) {
      if (usedTracks.has(t.id) || usedDets.has(d._i)) continue;
      usedTracks.add(t.id);
      usedDets.add(d._i);
      const cross = this._updateTrack(t, d, now, frameId, frameMs, zonePoly);
      if (cross) crossings.push(cross);
    }

    for (const t of trackList) {
      if (!usedTracks.has(t.id)) t.missed += 1;
    }

    // remove tracks não confirmados neste frame (evita pool cheio de fantasmas)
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
            this._updateTrack(t, d, now, frameId, frameMs, zonePoly);
            break;
          }
        }
        if (near) continue;
      }
      while (this.tracks.size >= this.maxTracks) {
        // descarta o mais velho / mais missed
        let worstId = null;
        let worstScore = -1;
        for (const [id, t] of this.tracks) {
          const score = t.missed * 1000 + (now - t.updatedAt);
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
      this.tracks.set(id, {
        id,
        label: d.label,
        action: d.action || "",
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
        lastCx: c.cx,
        lastCy: c.cy,
        insideZone: inside,
        path: [{ t: now, cx: c.cx, cy: c.cy, inside }],
        hits: 1,
      });
    }

    if (frameMs) this.lastAppliedFrameMs = Math.max(this.lastAppliedFrameMs, frameMs);
    return { applied: true, crossings };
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
      t.path = (t.path || []).slice(-16);
      t.path.push({ t: now, cx: c.cx, cy: c.cy, inside });
    }
    return crossings;
  }

  _centerDist(a, b) {
    const ca = center(a);
    const cb = center(b);
    return Math.hypot(ca.cx - cb.cx, ca.cy - cb.cy);
  }

  _updateTrack(t, d, now, frameId, frameMs, zonePoly) {
    const dt = Math.max(0.08, (now - t.updatedAt) / 1000);
    const c = center(d);
    const prevCx = t.lastCx ?? t.x + t.w / 2;
    const prevCy = t.lastCy ?? t.y + t.h / 2;

    if (this.kind === "object") {
      // objetos estáticos — só atualiza pose, sem velocidade
      const jump = Math.hypot(c.cx - prevCx, c.cy - prevCy);
      if (jump > 22) {
        // salto absurdo = alucinação; ignora update de posição
        t.missed = Math.max(0, t.missed - 1);
        t.updatedAt = now;
        t.sourceFrameId = frameId;
        t.sourceFrameMs = frameMs;
        return null;
      }
      t.vx = 0;
      t.vy = 0;
      t.x = t.x * 0.35 + d.x * 0.65;
      t.y = t.y * 0.35 + d.y * 0.65;
      t.w = t.w * 0.4 + d.w * 0.6;
      t.h = t.h * 0.4 + d.h * 0.6;
    } else {
      const rawVx = (c.cx - prevCx) / dt;
      const rawVy = (c.cy - prevCy) / dt;
      t.vx = t.vx * 0.4 + rawVx * 0.6;
      t.vy = t.vy * 0.4 + rawVy * 0.6;
      t.vx = Math.max(-20, Math.min(20, t.vx));
      t.vy = Math.max(-20, Math.min(20, t.vy));
      t.x = d.x;
      t.y = d.y;
      t.w = d.w;
      t.h = d.h;
    }

    t.lastCx = c.cx;
    t.lastCy = c.cy;
    t.missed = 0;
    t.updatedAt = now;
    t.sourceFrameId = frameId;
    t.sourceFrameMs = frameMs;
    t.hits = (t.hits || 1) + 1;
    if (d.action) t.action = d.action;
    if (!this.stickyLabel || !t.label) t.label = d.label;
    else if (d.label && OBJECT_KEEP.has(d.label)) t.label = d.label;

    const box = { x: t.x, y: t.y, w: t.w, h: t.h };
    const inside = zonePoly ? personCrossesZone(box, zonePoly) : !!t.insideZone;
    const cross = this._maybeCross(t, inside, now, c, frameId);
    t.path = (t.path || []).slice(-16);
    t.path.push({ t: now, cx: c.cx, cy: c.cy, inside });
    return cross;
  }

  _maybeCross(t, inside, now, c, frameId) {
    if (this.kind !== "person") {
      t.insideZone = inside;
      return null;
    }
    const was = !!t.insideZone;
    if (was === inside) return null;

    const speed = Math.hypot(t.vx, t.vy);
    const path = t.path || [];
    let moved = speed > 1.5;
    if (path.length >= 2) {
      const a = path[path.length - 1];
      const b = path[Math.max(0, path.length - 5)];
      moved = moved || Math.hypot(a.cx - b.cx, a.cy - b.cy) > 4;
    }
    if (!inside && t.missed >= 2 && !moved) {
      t.insideZone = inside;
      return null;
    }
    if (!moved && speed < 0.5) return null;

    t.insideZone = inside;
    return {
      trackId: t.id,
      direction: inside ? "enter" : "exit",
      ts: new Date(now).toISOString(),
      cx: c.cx,
      cy: c.cy,
      action: t.action || "",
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
  OBJECT_KEEP,
  isSaneBox,
  nms,
};
