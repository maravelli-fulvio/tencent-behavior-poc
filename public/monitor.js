(() => {
  const $ = (id) => document.getElementById(id);
  const video = $("video");
  const overlay = $("overlay");
  const octx = overlay.getContext("2d");

  let hls;
  let busy = false;
  let playUrl = "";
  let zone = [];
  let lastDet = null;
  let started = false;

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
      `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  setInterval(tickClock, 1000);
  tickClock();

  function syncOverlaySize() {
    const r = video.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, Math.floor(r.height));
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
  }

  // object-fit: contain → % da AI é do frame, não da área preta (letterbox)
  function contentRect() {
    const elW = overlay.width;
    const elH = overlay.height;
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    if (!vw || !vh) {
      return { left: 0, top: 0, w: elW, h: elH };
    }
    const scale = Math.min(elW / vw, elH / vh);
    const w = vw * scale;
    const h = vh * scale;
    return {
      left: (elW - w) / 2,
      top: (elH - h) / 2,
      w,
      h,
    };
  }

  function pctToCanvas(pt) {
    const r = contentRect();
    return {
      x: r.left + (Number(pt.x) / 100) * r.w,
      y: r.top + (Number(pt.y) / 100) * r.h,
      w: ((Number(pt.w) || 0) / 100) * r.w,
      h: ((Number(pt.h) || 0) / 100) * r.h,
    };
  }

  function drawBox(box, color, label) {
    const p = pctToCanvas(box);
    if (p.w < 2 || p.h < 2) return;
    octx.strokeStyle = color;
    octx.lineWidth = 2;
    octx.strokeRect(p.x, p.y, p.w, p.h);
    const tag = label || box.label || "";
    if (tag) {
      octx.font = "12px IBM Plex Sans, sans-serif";
      const tw = octx.measureText(tag).width + 8;
      const ty = Math.max(rTopSafe(p.y), p.y - 18);
      octx.fillStyle = color;
      octx.fillRect(p.x, ty, tw, 18);
      octx.fillStyle = "#fff";
      octx.fillText(tag, p.x + 4, ty + 13);
    }
  }

  function rTopSafe(y) {
    return Math.max(contentRect().top, y - 18);
  }

  function drawZone(poly, hit) {
    if (!poly || poly.length < 3) return;
    octx.beginPath();
    poly.forEach((pt, i) => {
      const p = pctToCanvas(pt);
      if (i === 0) octx.moveTo(p.x, p.y);
      else octx.lineTo(p.x, p.y);
    });
    octx.closePath();
    octx.setLineDash([6, 4]);
    octx.strokeStyle = COLORS.zona;
    octx.lineWidth = hit ? 3 : 2;
    octx.stroke();
    octx.setLineDash([]);
    if (hit) {
      octx.fillStyle = "rgba(231, 76, 60, 0.18)";
      octx.fill();
    }
    // rótulo na porta
    const a = pctToCanvas(poly[0]);
    octx.font = "11px IBM Plex Sans, sans-serif";
    octx.fillStyle = COLORS.zona;
    octx.fillText("área restrita · porta", a.x + 4, a.y + 14);
  }

  function paint() {
    syncOverlaySize();
    octx.clearRect(0, 0, overlay.width, overlay.height);
    drawZone(zone, !!(lastDet && lastDet.zoneHit));
    if (!lastDet) return;
    (lastDet.objects || []).forEach((o) =>
      drawBox(o, COLORS.objeto, o.label || "objeto")
    );
    (lastDet.people || []).forEach((p) => {
      const lab = p.action ? `pessoa · ${p.action}` : "pessoa";
      drawBox(p, COLORS.pessoa, lab);
    });
  }
  setInterval(paint, 80);

  function attachHls(url) {
    if (!url || url === playUrl) return;
    playUrl = url;
    if (hls) {
      hls.destroy();
      hls = null;
    }
    if (window.Hls && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        xhrSetup: (xhr) => {
          xhr.withCredentials = false;
        },
      });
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

  function renderFeed(history) {
    const feed = $("feed");
    feed.innerHTML = "";
    (history || []).forEach((row) => {
      const li = document.createElement("li");
      const t = document.createElement("div");
      t.className = "t";
      const zh = row.zoneHit ? " · ZONA" : "";
      t.textContent = `${new Date(row.ts).toLocaleTimeString("pt-BR")} · ${row.people || 0}p / ${row.objects || 0}obj${zh}`;
      const a = document.createElement("div");
      a.className = "a";
      a.textContent = row.answer;
      li.appendChild(t);
      li.appendChild(a);
      feed.appendChild(li);
    });
  }

  function showCaption(text) {
    const el = $("caption");
    if (!text) {
      el.classList.add("empty");
      el.textContent = "Aguardando análise…";
      return;
    }
    el.classList.remove("empty");
    el.textContent = text;
  }

  function applyDetections(det, summaryExtra) {
    if (!det) return;
    lastDet = det;
    $("countChip").textContent = `${det.people.length} pessoa · ${det.objects.length} obj`;
    showCaption(
      (det.summary || summaryExtra || "") +
        (det.zoneHit ? `\nZONA: ${det.zoneDetail || "hit"}` : "")
    );
    setPill(
      $("pillZone"),
      det.zoneHit ? "warn" : "on",
      det.zoneHit ? "Zona: HIT" : "Zona: livre"
    );
    paint();
  }

  async function refreshStatus() {
    const r = await fetch("/api/status");
    const s = await r.json();
    const active = s.stream === "active";
    $("statusPill").classList.toggle("on", active);
    $("statusText").textContent = active
      ? `Ao vivo · ${s.model}`
      : "Stream off — republicando…";
    $("streamChip").textContent = `Stream: ${s.stream}`;
    setPill($("pillStream"), active ? "on" : "warn", `Stream: ${s.stream}`);
    if (Array.isArray(s.zone)) zone = s.zone;
    if (s.playHls) attachHls(s.playHls);
    if (s.monitoring) {
      $("btnStart").disabled = true;
      $("btnStop").disabled = false;
      $("aiChip").textContent = s.analyzeBusy ? "AI: analisando…" : "AI: ativa";
      setPill($("pillAi"), "on", "Análise: ativa (servidor)");
    }
    if (s.lastError) {
      $("aiChip").textContent = "AI: erro";
      setPill($("pillAi"), "off", "Análise: erro");
      if (!s.lastAnalysis) showCaption("Erro: " + s.lastError);
    }
    if (s.lastAnalysis?.detections) {
      applyDetections(s.lastAnalysis.detections);
    }
    renderFeed(s.history);
    return s;
  }

  async function analyzeOnce() {
    if (busy) return;
    busy = true;
    $("aiChip").textContent = "AI: analisando…";
    setPill($("pillAi"), "warn", "Análise: rodando");
    $("btnOnce").disabled = true;
    showCaption("Analisando frame no servidor (TokenHub)…");
    try {
      // Sem canvas do browser — servidor puxa frame via ffmpeg (evita CORS/taint)
      const r = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const row = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(row.error || `HTTP ${r.status}`);
      if (!row || !row.detections) {
        throw new Error(
          (row && row.error) || "análise vazia — tente de novo em alguns segundos"
        );
      }
      applyDetections(row.detections);
      await refreshStatus();
      $("aiChip").textContent = "AI: ok";
      setPill($("pillAi"), "on", "Análise: ok");
    } catch (e) {
      const msg = String(e.message || e);
      $("aiChip").textContent = "AI: erro";
      setPill($("pillAi"), "off", "Análise: erro");
      showCaption(
        msg.includes("TOKENHUB_API_KEY")
          ? "Falta TOKENHUB_API_KEY no Render → Environment. Sem a chave a AI não roda e as caixas não aparecem."
          : "Erro: " + msg
      );
    } finally {
      busy = false;
      $("btnOnce").disabled = false;
    }
  }

  async function startMonitor() {
    const intervalSec = Number($("intervalSec").value || 20);
    showCaption("Monitoramento ligado — aguardando 1ª análise TokenHub…");
    const r = await fetch("/api/monitor/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intervalSec }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      showCaption("Erro ao iniciar: " + (body.error || r.status));
      return;
    }
    $("btnStart").disabled = true;
    $("btnStop").disabled = false;
    started = true;
    await refreshStatus();
    await analyzeOnce();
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
  window.addEventListener("resize", paint);

  refreshStatus()
    .then(async (s) => {
      if (!s.monitoring && !started) {
        await startMonitor();
      }
    })
    .catch((e) => {
      $("statusText").textContent = "Falha: " + e.message;
    });
  setInterval(refreshStatus, 3000);
})();
