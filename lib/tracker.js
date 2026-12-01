/**
 * Rastreador contínuo + cruzamento de porta (entrada/saída).
 * IoU matching, velocidade, oclusão breve; respostas atrasadas não rebobinam tracks.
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
    this.maxMissed = opts.maxMissed ?? (kind === "person" ? 5 : 6);
    this.iouThreshold = opts.iouThreshold ?? (kind === "person" ? 0.1 : 0.2);
    this.stickyLabel = !!opts.stickyLabel;
    this.lastAppliedFrameMs = 0;
    this.predHorizonSec = opts.predHorizonSec ?? 3;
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
    const predSec = Math.min(age, this.predHorizonSec);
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
      sourceFrameMs: t.sourceFrameMs || null,
      insideZone: !!t.insideZone,
      predicted: age > 0.05,
      vx: t.vx,
      vy: t.vy,
    };
  }

  /**
   * @returns {{ applied: boolean, reason?: string, crossings: Array }}
   */
  ingest(detections, meta = {}) {
    const now = meta.now || Date.now();
    const frameId = meta.frameId || null;
    const frameMs = meta.frameCapturedAtMs || 0;
    const zonePoly = meta.zonePoly || null;
    const crossings = [];

    // resposta atrasada: não rebobina posição
    if (frameMs && frameMs < this.lastAppliedFrameMs) {
      return { applied: false, reason: "stale_frame", crossings };
    }

    const dets = (detections || []).map((d, i) => ({
      ...d,
      _i: i,
      label:
        this.kind === "object"
          ? normalizeObjectLabel(d.label)
          : d.label || "pessoa",
    }));

    if (this.kind === "object" && !meta.allowExtraObjects) {
      for (let i = dets.length - 1; i >= 0; i--) {
        if (!OBJECT_KEEP.has(dets[i].label)) dets.splice(i, 1);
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
        // matching por IoU ou proximidade de centro (oclusão / pose change)
        const score = iou(t, d);
        const dist = this._centerDist(t, d);
        if (score >= this.iouThreshold || dist < (this.kind === "person" ? 14 : 10)) {
          pairs.push({ t, d, score: score + (dist < 8 ? 0.2 : 0) });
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
      if (!usedTracks.has(t.id)) {
        t.missed += 1;
        // oclusão: mantém predição; não gera "saída" só por miss
      }
    }

    for (const d of dets) {
      if (usedDets.has(d._i)) continue;
      if (this.kind === "object") {
        let near = false;
        for (const t of this.tracks.values()) {
          if (t.missed > this.maxMissed) continue;
          if (iou(t, d) >= 0.1 || this._centerDist(t, d) < 9) {
            near = true;
            const cross = this._updateTrack(t, d, now, frameId, frameMs, zonePoly);
            if (cross) crossings.push(cross);
            break;
          }
        }
        if (near) continue;
      }
      const id = this.nextId++;
      const c = center(d);
      const inside = zonePoly ? pointInPolygon(c, zonePoly) : false;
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
      });
    }

    for (const [id, t] of this.tracks) {
      if (t.missed > this.maxMissed + 2) this.tracks.delete(id);
    }

    if (frameMs) this.lastAppliedFrameMs = Math.max(this.lastAppliedFrameMs, frameMs);
    return { applied: true, crossings };
  }

  /** Atualiza insideZone via predição (para passagens rápidas entre VLMs). */
  tickDoor(zonePoly, now = Date.now()) {
    if (!zonePoly || this.kind !== "person") return [];
    const crossings = [];
    for (const t of this.tracks.values()) {
      if (t.missed > this.maxMissed) continue;
      const pub = this.toPublic(t, now);
      const c = center(pub);
      const inside = pointInPolygon(c, zonePoly);
      const cross = this._maybeCross(t, inside, now, c, null);
      if (cross) crossings.push(cross);
      t.path = (t.path || []).slice(-12);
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
    const dt = Math.max(0.05, (now - t.updatedAt) / 1000);
    const c = center(d);
    const prevCx = t.lastCx ?? t.x + t.w / 2;
    const prevCy = t.lastCy ?? t.y + t.h / 2;
    const rawVx = (c.cx - prevCx) / dt;
    const rawVy = (c.cy - prevCy) / dt;
    t.vx = t.vx * 0.5 + rawVx * 0.5;
    t.vy = t.vy * 0.5 + rawVy * 0.5;
    t.vx = Math.max(-30, Math.min(30, t.vx));
    t.vy = Math.max(-30, Math.min(30, t.vy));
    t.x = d.x;
    t.y = d.y;
    t.w = d.w;
    t.h = d.h;
    t.lastCx = c.cx;
    t.lastCy = c.cy;
    t.missed = 0;
    t.updatedAt = now;
    t.sourceFrameId = frameId;
    t.sourceFrameMs = frameMs;
    if (d.action) t.action = d.action;
    if (!this.stickyLabel || !t.label) t.label = d.label;
    else if (d.label && OBJECT_KEEP.has(d.label)) t.label = d.label;

    const inside = zonePoly ? pointInPolygon(c, zonePoly) : !!t.insideZone;
    const cross = this._maybeCross(t, inside, now, c, frameId);
    t.path = (t.path || []).slice(-12);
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

    // sentado ao lado / jitter: exige deslocamento mínimo recente
    const path = t.path || [];
    let moved = Math.hypot(t.vx, t.vy) > 1.2;
    if (path.length >= 2) {
      const a = path[path.length - 1];
      const b = path[Math.max(0, path.length - 4)];
      moved = moved || Math.hypot(a.cx - b.cx, a.cy - b.cy) > 3;
    }
    // sumiço atrás de cadeira (miss alto) sem movimento → não é saída pela porta
    if (!inside && t.missed >= 2 && !moved) {
      t.insideZone = inside;
      return null;
    }
    if (!moved && Math.hypot(t.vx, t.vy) < 0.4) {
      // micro-jitter na borda
      return null;
    }

    t.insideZone = inside;
    const direction = inside ? "enter" : "exit";
    return {
      trackId: t.id,
      direction,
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
