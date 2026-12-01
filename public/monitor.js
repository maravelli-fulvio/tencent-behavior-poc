(() => {
  const $ = (id) => document.getElementById(id);
  const video = $("video");
  const overlay = $("overlay");
  const octx = overlay.getContext("2d");
  const analysisImg = $("analysisImg");
  const analysisOverlay = $("analysisOverlay");
  const actx = analysisOverlay.getContext("2d");

  let hls;
  let busy = false;
  let playUrl = "";
  let zone = [];
  let tracks = { people: [], objects: [], zoneLiveHit: false };
  let lastAnalysis = null;
  let started = false;
  let hasFirstBox = false;
  let trackPollMs = 100;
  let lastTrackPaint = 0;
  let paintCount = 0;
  let paintWindowStart = performance.now();
  let measuredTrackHz = 0;
  let intervalExplicit = localStorage.getItem("tb_interval_explicit") === "1";

  const COLORS = {
    pessoa: "#3b82f6",
    objeto: "#e67e22",
    zona: "#e74c3c",
  };

  function setPill(el, mode, text) {
    el.classList.remove("on", "warn", "off");
    if (mode) el.classList.add(mode);
    el.querySelector("span:last-child").textContent = text;
  }

  function tickClock() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    $("clockChip").textContent =
      `Painel ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  setInterval(tickClock, 1000);
  tickClock();

  function syncCanvas(canvas, el) {
    const r = el.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, Math.floor(r.height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function contentRect(mediaEl, canvas) {
    const elW = canvas.width;
    const elH = canvas.height;
    const vw = mediaEl.videoWidth || mediaEl.naturalWidth || 0;
    const vh = mediaEl.videoHeight || mediaEl.naturalHeight || 0;
    if (!vw || !vh) return { left: 0, top: 0, w: elW, h: elH };
    const scale = Math.min(elW / vw, elH / vh);
    const w = vw * scale;
    const h = vh * scale;
    return { left: (elW - w) / 2, top: (elH - h) / 2, w, h };
  }

  function pctToCanvas(pt, rect) {
    return {
      x: rect.left + (Number(pt.x) / 100) * rect.w,
      y: rect.top + (Number(pt.y) / 100) * rect.h,
      w: ((Number(pt.w) || 0) / 100) * rect.w,
      h: ((Number(pt.h) || 0) / 100) * rect.h,
    };
  }

  function drawBox(ctx, rect, box, color, label) {
    const p = pctToCanvas(box, rect);
    if (p.w < 2 || p.h < 2) return;
    const stale = !!box.stale || (box.ageSec != null && box.ageSec > 8);
    const predicted = !!box.predicted && !stale;
    ctx.save();
    ctx.globalAlpha = stale ? 0.45 : predicted ? 0.85 : 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = stale ? 1.5 : 2;
    if (stale || predicted) ctx.setLineDash([5, 4]);
    else ctx.setLineDash([]);
    ctx.strokeRect(p.x, p.y, p.w, p.h);
    ctx.setLineDash([]);
    const tag = label || box.label || "";
    if (tag) {
      ctx.font = "12px IBM Plex Sans, sans-serif";
      const tw = ctx.measureText(tag).width + 8;
      const ty = Math.max(rect.top, p.y - 18);
      ctx.fillStyle = color;
      ctx.fillRect(p.x, ty, tw, 18);
      ctx.fillStyle = "#fff";
      ctx.fillText(tag, p.x + 4, ty + 13);
    }
    ctx.restore();
  }

  function drawZone(ctx, rect, poly, hit) {
    if (!poly || poly.length < 3) return;
    ctx.beginPath();
    poly.forEach((pt, i) => {
      const p = pctToCanvas(pt, rect);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = COLORS.zona;
    ctx.lineWidth = hit ? 3 : 2;
    ctx.stroke();
    ctx.setLineDash([]);
    if (hit) {
      ctx.fillStyle = "rgba(231, 76, 60, 0.18)";
      ctx.fill();
    }
    const a = pctToCanvas(poly[0], rect);
    ctx.font = "11px IBM Plex Sans, sans-serif";
    ctx.fillStyle = COLORS.zona;
    ctx.fillText(hit ? "porta · HIT" : "área restrita · porta", a.x + 4, a.y + 14);
  }

  function paintLiveFixed() {
    syncCanvas(overlay, video);
    const rect = contentRect(video, overlay);
    octx.clearRect(0, 0, overlay.width, overlay.height);
    drawZone(octx, rect, zone, !!tracks.zoneLiveHit);

    if (!hasFirstBox) {
      paintCount++;
      return;
    }

    (tracks.objects || [])
      .filter((o) => (o.ageSec == null || o.ageSec < 40) && o.w >= 2 && o.h >= 2)
      .forEach((o) =>
        drawBox(octx, rect, o, COLORS.objeto, o.label || "objeto")
      );
    (tracks.people || []).forEach((p) => {
      const age =
        p.ageSec != null && p.ageSec > 1.5
          ? ` · ${Math.round(p.ageSec)}s`
          : "";
      const lab = p.action
        ? `pessoa · ${p.action}${age}`
        : `pessoa #${p.trackId || ""}${age}`;
      drawBox(octx, rect, p, COLORS.pessoa, lab);
    });

    paintCount++;
    const elapsed = performance.now() - paintWindowStart;
    if (elapsed >= 1000) {
      measuredTrackHz = Math.round((paintCount * 1000) / elapsed);
      paintCount = 0;
      paintWindowStart = performance.now();
    }
  }

  function paintAnalysis() {
    syncCanvas(analysisOverlay, analysisImg);
    const rect = contentRect(analysisImg, analysisOverlay);
    actx.clearRect(0, 0, analysisOverlay.width, analysisOverlay.height);
    if (!lastAnalysis?.detections) return;
    drawZone(actx, rect, zone, !!lastAnalysis.detections.zoneHit);
    const det = lastAnalysis.detections;
    (det.objects || []).forEach((o) =>
      drawBox(actx, rect, o, COLORS.objeto, o.label || "objeto")
    );
    (det.people || []).forEach((p) => {
      const lab = p.action ? `pessoa · ${p.action}` : "pessoa";
      drawBox(actx, rect, p, COLORS.pessoa, lab);
    });
  }

  // remove broken paintLive - use only fixed
  function paintLoop() {
    paintLiveFixed();
    paintAnalysis();
    requestAnimationFrame(paintLoop);
  }
  requestAnimationFrame(paintLoop);

  function attachHls(url) {
    if (!url || url === playUrl) return;
    playUrl = url;
    if (hls) {
      hls.destroy();
      hls = null;
    }
    if (window.Hls && Hls.isSupported()) {
      hls = new Hls({ enableWorker: true, lowLatencyMode: true });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          playUrl = "";
          setTimeout(() => attachHls(url), 4000);
        }
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
      video.play().catch(() => {});
    }
  }

  function showCaption(el, text, empty) {
    if (!text) {
      el.classList.add("empty");
      el.textContent = empty || "Aguardando primeira análise";
      return;
    }
    el.classList.remove("empty");
    el.textContent = text;
  }

  function renderFeed(history) {
    const feed = $("feed");
    feed.innerHTML = "";
    (history || []).forEach((row) => {
      const li = document.createElement("li");
      const t = document.createElement("div");
      t.className = "t";
      const zh = row.zoneHit ? " · ZONA" : "";
      const frameT = row.frameCapturedAt
        ? ` · frame ${new Date(row.frameCapturedAt).toLocaleTimeString("pt-BR")}`
        : "";
      t.textContent = `${new Date(row.ts).toLocaleTimeString("pt-BR")}${frameT} · ${row.people || 0}p / ${row.objects || 0}obj${zh}`;
      const a = document.createElement("div");
      a.className = "a";
      a.textContent = row.answer;
      li.appendChild(t);
      li.appendChild(a);
      if (row.imageUrl) {
        const img = document.createElement("img");
        img.src = row.imageUrl;
        img.alt = "evento";
        img.style.cssText =
          "display:block;width:100%;max-height:120px;object-fit:cover;margin-top:0.4rem;border-radius:6px";
        li.appendChild(img);
      }
      feed.appendChild(li);
    });
  }

  function applyAnalysis(row) {
    if (!row) return;
    lastAnalysis = row;
    const det = row.detections || {};
    if ((det.people && det.people.length) || (det.objects && det.objects.length)) {
      hasFirstBox = true;
    }
    if (row.frame?.imageUrl) {
      analysisImg.hidden = false;
      if (analysisImg.src.indexOf(row.frame.id) === -1) {
        analysisImg.onload = () => paintAnalysis();
        analysisImg.src = row.frame.imageUrl + "?t=" + encodeURIComponent(row.frame.id);
      }
      $("frameIdChip").textContent = `ID: ${row.frame.id}`;
      $("frameTimeChip").textContent = `Frame ${new Date(
        row.frame.capturedAt
      ).toLocaleTimeString("pt-BR")}`;
    }
    const lag =
      row.lagMs != null ? `Lag captura→AI: ${Math.round(row.lagMs)} ms` : "";
    showCaption(
      $("analysisCaption"),
      [
        det.summary || row.answer || "",
        det.zoneHit ? `Zona no frame: HIT (${det.zoneDetail || ""})` : "Zona no frame: livre",
        lag,
      ]
        .filter(Boolean)
        .join("\n")
    );
    if (row.lagMs != null) {
      $("lagChip").textContent = `Lag AI: ${Math.round(row.lagMs)}ms`;
    }
  }

  async function pollTracks() {
    try {
      const r = await fetch("/api/tracks");
      const t = await r.json();
      tracks = t;
      zone = t.zone || zone;
      const nP = t.counts?.people || 0;
      const nO = t.counts?.objects || 0;
      if (nP || nO) hasFirstBox = true;
      $("countChip").textContent = hasFirstBox
        ? `${nP} pessoa · ${nO} obj · ${measuredTrackHz || "—"} Hz`
        : "Aguardando primeira análise";
      setPill(
        $("pillZone"),
        t.zoneLiveHit ? "warn" : "on",
        t.zoneLiveHit
          ? `Zona ao vivo: HIT (${t.zoneLiveDetail || ""})`
          : "Zona ao vivo: livre"
      );
      showCaption(
        $("caption"),
        hasFirstBox
          ? t.zoneLiveHit
            ? `Ao vivo · porta HIT: ${t.zoneLiveDetail || ""}`
            : "Ao vivo · porta livre (histórico de eventos na lateral)"
          : null,
        "Aguardando primeira análise"
      );
    } catch (_) {}
  }

  async function refreshStatus() {
    const r = await fetch("/api/status");
    const s = await r.json();
    const active = s.stream === "active";
    $("statusPill").classList.toggle("on", active);
    $("statusText").textContent = active
      ? `Ao vivo · ${s.model}`
      : "Stream off";
    $("streamChip").textContent = `Stream: ${s.stream}`;
    setPill($("pillStream"), active ? "on" : "warn", `Stream: ${s.stream}`);
    if (Array.isArray(s.zone)) zone = s.zone;
    if (s.playHls) attachHls(s.playHls);
    if (s.tracks) tracks = s.tracks;

    if (s.monitoring) {
      $("btnStart").disabled = true;
      $("btnStop").disabled = false;
      const lastFin = s.metrics?.lastAnalyzeFinishedAt || s.lastAnalysis?.ts;
      const ageAi = lastFin
        ? Math.max(0, Math.round((Date.now() - new Date(lastFin).getTime()) / 1000))
        : null;
      const ageTxt = ageAi != null ? ` · última há ${ageAi}s` : "";
      $("aiChip").textContent = s.analyzeBusy
        ? `AI: TokenHub… (${s.inflight || 0}/${s.maxInflight || 3})${ageTxt}`
        : `AI: ativa${ageTxt}`;
      setPill(
        $("pillAi"),
        s.analyzeBusy ? "warn" : ageAi != null && ageAi > 60 ? "warn" : "on",
        s.analyzeBusy
          ? `Análise: TokenHub (${s.inflight || 0} em voo)`
          : ageAi != null && ageAi > 60
            ? `Análise: lenta (há ${ageAi}s)`
            : "Análise: ativa"
      );
    }

    if (s.lastError) {
      $("aiChip").textContent = "AI: erro";
      setPill($("pillAi"), "off", "Análise: erro");
      if (!s.lastAnalysis) {
        showCaption($("caption"), "Erro: " + s.lastError);
      }
    }

    if (s.lastAnalysis) applyAnalysis(s.lastAnalysis);

    const m = s.metrics || {};
    if (s.intervalSec && $("intervalSec").value !== String(s.intervalSec) && !intervalExplicit) {
      $("intervalSec").value = String(s.intervalSec);
    }
    $("metricsNote").textContent =
      `TokenHub a cada ${s.intervalSec}s · inflight ${s.inflight || 0}/${s.maxInflight || 2} · ` +
      `iniciadas ${m.started || 0} · ok ${m.completed || 0} · desc. ${m.discarded || 0} · 429 ${m.http429 || 0} · ` +
      `p50 ${m.latencyP50Ms != null ? Math.round(m.latencyP50Ms) + "ms" : "—"} · ` +
      `p95 ${m.latencyP95Ms != null ? Math.round(m.latencyP95Ms) + "ms" : "—"} · ` +
      `paint ~${measuredTrackHz || "—"} Hz.`;

    renderFeed(s.history);
    return s;
  }

  async function analyzeOnce() {
    if (busy) return;
    busy = true;
    $("btnOnce").disabled = true;
    showCaption($("caption"), "Analisando frame (TokenHub)…");
    try {
      const r = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const row = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(row.error || `HTTP ${r.status}`);
      if (!row || !row.detections) throw new Error("análise vazia");
      applyAnalysis(row);
      await refreshStatus();
      await pollTracks();
    } catch (e) {
      showCaption($("caption"), "Erro: " + (e.message || e));
      setPill($("pillAi"), "off", "Análise: erro");
    } finally {
      busy = false;
      $("btnOnce").disabled = false;
    }
  }

  // intervalo: default 2s; se operador mudar o select, marca explicit
  (function initIntervalSelect() {
    const sel = $("intervalSec");
    const saved = localStorage.getItem("tb_interval_sec");
    if (intervalExplicit && saved && [...sel.options].some((o) => o.value === saved)) {
      sel.value = saved;
    } else if ([...sel.options].some((o) => o.value === "12" || o.value === "20") && !intervalExplicit) {
      // migra herança antiga do painel para 2s
      sel.value = "2";
    }
    sel.addEventListener("change", () => {
      intervalExplicit = true;
      localStorage.setItem("tb_interval_explicit", "1");
      localStorage.setItem("tb_interval_sec", sel.value);
    });
  })();

  async function startMonitor() {
    const intervalSec = Number($("intervalSec").value || 2);
    const r = await fetch("/api/monitor/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intervalSec,
        explicit: intervalExplicit,
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      showCaption($("caption"), "Erro ao iniciar: " + (body.error || r.status));
      return;
    }
    $("btnStart").disabled = true;
    $("btnStop").disabled = false;
    started = true;
    await refreshStatus();
  }

  async function stopMonitor() {
    await fetch("/api/monitor/stop", { method: "POST" });
    $("btnStart").disabled = false;
    $("btnStop").disabled = true;
    started = false;
    $("aiChip").textContent = "AI: parada";
    setPill($("pillAi"), "", "Análise: parada");
  }

  $("btnStart").addEventListener("click", () => startMonitor());
  $("btnStop").addEventListener("click", () => stopMonitor());
  $("btnOnce").addEventListener("click", () => analyzeOnce());
  window.addEventListener("resize", () => {
    paintLiveFixed();
    paintAnalysis();
  });

  refreshStatus()
    .then(async (s) => {
      if (!s.monitoring && !started) await startMonitor();
    })
    .catch((e) => {
      $("statusText").textContent = "Falha: " + e.message;
    });

  setInterval(refreshStatus, 4000);
  setInterval(pollTracks, trackPollMs);
})();
