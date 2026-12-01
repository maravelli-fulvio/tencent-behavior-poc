/**
 * Rastreador contínuo: IoU matching + velocidade entre ciclos TokenHub.
 * Pessoas e objetos em pools separados; miss curta não apaga o track.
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

const OBJECT_KEEP = new Set(["monitor", "notebook", "cadeira"]);

function normalizeObjectLabel(label) {
  const s = String(label || "objeto").toLowerCase();
  if (s.includes("monitor") || s.includes("tela") || s.includes("screen"))
    return "monitor";
  if (s.includes("notebook") || s.includes("laptop") || s.includes("macbook"))
    return "notebook";
  if (s.includes("cadeira") || s.includes("chair")) return "cadeira";
  if (s.includes("teclado") || s.includes("keyboard")) return "teclado";
  return s.split(/\s+/)[0] || "objeto";
}

class TrackPool {
  constructor(kind, opts = {}) {
    this.kind = kind;
    this.tracks = new Map();
    this.nextId = 1;
    this.maxMissed = opts.maxMissed ?? (kind === "person" ? 3 : 5);
    this.iouThreshold = opts.iouThreshold ?? (kind === "person" ? 0.15 : 0.25);
    this.stickyLabel = !!opts.stickyLabel;
  }

  list(now = Date.now()) {
    const out = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      out.push(this.toPublic(t, now));
    }
    return out;
  }

  toPublic(t, now = Date.now()) {
    const age = Math.max(0, (now - t.updatedAt) / 1000);
    // predição linear curta (até 2.5s) entre ciclos VLM
    const predSec = Math.min(age, 2.5);
    const x = t.x + t.vx * predSec;
    const y = t.y + t.vy * predSec;
    return {
      trackId: t.id,
      kind: this.kind,
      label: t.label,
      action: t.action || "",
      x: Math.max(0, Math.min(100, x)),
      y: Math.max(0, Math.min(100, y)),
      w: Math.max(1, Math.min(100, t.w)),
      h: Math.max(1, Math.min(100, t.h)),
      missed: t.missed,
      updatedAt: t.updatedAt,
      sourceFrameId: t.sourceFrameId || null,
      predicted: age > 0.05,
    };
  }

  ingest(detections, meta = {}) {
    const now = meta.now || Date.now();
    const frameId = meta.frameId || null;
    const dets = (detections || []).map((d, i) => ({
      ...d,
      _i: i,
      label:
        this.kind === "object"
          ? normalizeObjectLabel(d.label)
          : d.label || "pessoa",
    }));

    if (this.kind === "object") {
      // filtra teclado/outros por padrão; allowExtras libera
      if (!meta.allowExtraObjects) {
        for (let i = dets.length - 1; i >= 0; i--) {
          if (!OBJECT_KEEP.has(dets[i].label)) dets.splice(i, 1);
        }
      }
    }

    const trackList = [...this.tracks.values()].filter(
      (t) => t.missed <= this.maxMissed + 1
    );
    const usedTracks = new Set();
    const usedDets = new Set();
    const pairs = [];

    for (const t of trackList) {
      for (const d of dets) {
        const score = iou(t, d);
        if (score >= this.iouThreshold) pairs.push({ t, d, score });
      }
    }
    pairs.sort((a, b) => b.score - a.score);

    for (const { t, d, score } of pairs) {
      if (usedTracks.has(t.id) || usedDets.has(d._i)) continue;
      usedTracks.add(t.id);
      usedDets.add(d._i);
      this._updateTrack(t, d, now, frameId, score);
    }

    for (const t of trackList) {
      if (!usedTracks.has(t.id)) t.missed += 1;
    }

    for (const d of dets) {
      if (usedDets.has(d._i)) continue;
      // evita duplicar objetos muito próximos de track existente
      if (this.kind === "object") {
        let near = false;
        for (const t of this.tracks.values()) {
          if (t.missed > this.maxMissed) continue;
          if (iou(t, d) >= 0.12 || this._centerDist(t, d) < 8) {
            near = true;
            this._updateTrack(t, d, now, frameId, iou(t, d));
            break;
          }
        }
        if (near) continue;
      }
      const id = this.nextId++;
      const c = center(d);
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
        lastCx: c.cx,
        lastCy: c.cy,
      });
    }

    for (const [id, t] of this.tracks) {
      if (t.missed > this.maxMissed + 2) this.tracks.delete(id);
    }
  }

  _centerDist(a, b) {
    const ca = center(a);
    const cb = center(b);
    const dx = ca.cx - cb.cx;
    const dy = ca.cy - cb.cy;
    return Math.hypot(dx, dy);
  }

  _updateTrack(t, d, now, frameId, _score) {
    const dt = Math.max(0.05, (now - t.updatedAt) / 1000);
    const c = center(d);
    const prevCx = t.lastCx ?? t.x + t.w / 2;
    const prevCy = t.lastCy ?? t.y + t.h / 2;
    const rawVx = (c.cx - prevCx) / dt;
    const rawVy = (c.cy - prevCy) / dt;
    t.vx = t.vx * 0.55 + rawVx * 0.45;
    t.vy = t.vy * 0.55 + rawVy * 0.45;
    // amortece velocidade absurda
    t.vx = Math.max(-25, Math.min(25, t.vx));
    t.vy = Math.max(-25, Math.min(25, t.vy));
    t.x = d.x;
    t.y = d.y;
    t.w = d.w;
    t.h = d.h;
    t.lastCx = c.cx;
    t.lastCy = c.cy;
    t.missed = 0;
    t.updatedAt = now;
    t.sourceFrameId = frameId;
    if (d.action) t.action = d.action;
    if (!this.stickyLabel || !t.label) t.label = d.label;
    else if (d.label && OBJECT_KEEP.has(d.label)) t.label = d.label;
  }

  prune() {
    for (const [id, t] of this.tracks) {
      if (t.missed > this.maxMissed) this.tracks.delete(id);
    }
  }
}

function zoneHitsForPeople(people, zonePoly) {
  const hits = [];
  for (const p of people || []) {
    const c = center(p);
    if (pointInPolygon(c, zonePoly)) hits.push(p);
  }
  return hits;
}

module.exports = {
  TrackPool,
  iou,
  center,
  pointInPolygon,
  zoneHitsForPeople,
  normalizeObjectLabel,
  OBJECT_KEEP,
};
