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
  let serverTracks = { people: [], objects: [], zoneLiveHit: false };
  // objetos vistos pelo detector local (ao vivo), chave: classe + posição
  let liveObjs = [];
  let displayPeople = [];
  let lastAnalysis = null;
  let started = false;
  let hasFirstBox = false;
  let trackPollMs = 200;
  let paintCount = 0;
  let paintWindowStart = performance.now();
  let measuredPaintHz = 0;
  let intervalExplicit = localStorage.getItem("tb_interval_explicit") === "1";
  let videoAvailable = true;
  let effectiveIntervalSec = 2;

  const motion = new LiveMotionTracker();
  window.__motion = motion;
  let posUpdateCount = 0;
  let posWindowStart = performance.now();
  let measuredPosHz = 0;
  let lastPosAgeSec = null;
  let lastLivePost = 0;

  const COLORS = {
    pessoa: "#3b82f6",
    monitor: "#f97316",
    cadeira: "#22c55e",
    objeto: "#f97316",
    objetoClaro: "#f97316",
    zona: "#e74c3c",
  };

  // Cadeiras estáticas NÃO são mais desenhadas sem evidência visual atual.
  // Mantido apenas como referência para evitar falso positivo de "pessoa" em
  // encostos de cadeira vazios (score baixo).
  const STATIC_CHAIRS = [
    { x: 19.5, y: 28, w: 6.5, h: 9 },
    { x: 25, y: 39.5, w: 8, h: 19 },
    { x: 11.5, y: 62, w: 10.5, h: 13 },
    { x: 30, y: 17, w: 6.5, h: 10 },
    { x: 5.5, y: 30, w: 6.5, h: 7 },
    { x: 7.5, y: 37, w: 6.5, h: 8 },
    { x: 19.5, y: 13.5, w: 6, h: 7.5 },
    { x: 23.8, y: 9.5, w: 4, h: 8 },
    { x: 14.5, y: 11, w: 3.8, h: 7 },
    { x: 75, y: 74, w: 11, h: 26 },
  ];
  let diagMode = new URLSearchParams(location.search).get("diag") === "1";
  window.__setDiag = (on) => {
    diagMode = !!on;
    paintLiveFixed();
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

  /** Retângulo útil do mídia (desconta barras pretas letterbox). */
  function contentRect(mediaEl, canvas) {
    const elW = canvas.width;
    const elH = canvas.height;
    const vw = mediaEl.videoWidth || mediaEl.naturalWidth || 0;
    const vh = mediaEl.videoHeight || mediaEl.naturalHeight || 0;
    if (!vw || !vh) return { left: 0, top: 0, w: elW, h: elH, ok: false };
    const scale = Math.min(elW / vw, elH / vh);
    const w = vw * scale;
    const h = vh * scale;
    return { left: (elW - w) / 2, top: (elH - h) / 2, w, h, ok: true };
  }

  function pctToCanvas(pt, rect) {
    return {
      x: rect.left + (Number(pt.x) / 100) * rect.w,
      y: rect.top + (Number(pt.y) / 100) * rect.h,
      w: ((Number(pt.w) || 0) / 100) * rect.w,
      h: ((Number(pt.h) || 0) / 100) * rect.h,
    };
  }

  function drawBox(ctx, rect, box, color, label, style) {
    const p = pctToCanvas(box, rect);
    if (p.w < 2 || p.h < 2) return;
    const predicted = !!(style && style.predicted);
    const stale = !!(style && style.stale);
    const person = !!(style && style.emphasis === "person");
    const labelH = person ? 13 : 11;
    ctx.save();
    // pessoas: traço fino e nítido; objetos: traço fino e translúcido
    ctx.globalAlpha = stale ? 0.4 : person ? 1 : 0.8;
    ctx.strokeStyle = color;
    ctx.lineWidth = person ? 1.5 : 1;
    if (predicted || stale) ctx.setLineDash([3, 2]);
    else ctx.setLineDash([]);
    ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w, p.h);
    ctx.setLineDash([]);
    const tag = label || box.label || "";
    if (tag) {
      ctx.font = person
        ? "bold 9px IBM Plex Sans, sans-serif"
        : "8px IBM Plex Sans, sans-serif";
      const tw = Math.min(ctx.measureText(tag).width + 6, rect.w - 4);
      let ty = p.y - labelH;
      if (ty < rect.top) ty = Math.min(rect.top + rect.h - labelH, p.y + 2);
      const tx = Math.max(rect.left, Math.min(p.x, rect.left + rect.w - tw));
      if (person) {
        ctx.fillStyle = color;
        ctx.fillRect(tx, ty, tw, labelH);
        ctx.fillStyle = "#fff";
      } else {
        // objeto: só o texto colorido, sem bloco cheio (menos poluição)
        ctx.fillStyle = "rgba(8,14,22,0.55)";
        ctx.fillRect(tx, ty, tw, labelH);
        ctx.fillStyle = color;
      }
      ctx.fillText(tag, tx + 3, ty + labelH - 3);
    }
    ctx.restore();
  }

  function doorPath(ctx, rect, poly) {
    ctx.beginPath();
    poly.forEach((pt, i) => {
      const p = pctToCanvas(pt, rect);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
  }

  /** Contorno da porta: pontilhado animado livre; sólido + pulsando quando há alguém dentro. */
  function drawZone(ctx, rect, poly, hit) {
    if (!poly || poly.length < 3) return;
    const t = performance.now();
    const pulse = 0.5 + 0.5 * Math.sin(t / 160);
    doorPath(ctx, rect, poly);
    ctx.fillStyle = hit
      ? `rgba(231, 76, 60, ${0.16 + 0.2 * pulse})`
      : "rgba(231, 76, 60, 0.05)";
    ctx.fill();
    ctx.save();
    ctx.strokeStyle = COLORS.zona;
    ctx.lineJoin = "round";
    if (hit) {
      ctx.lineWidth = 2.5;
      ctx.setLineDash([]);
    } else {
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = -(t / 70) % 12;
    }
    doorPath(ctx, rect, poly);
    ctx.stroke();
    ctx.restore();

    const a = pctToCanvas(poly[0], rect);
    const label = hit ? "PORTA · ALGUÉM DENTRO" : "área restrita · porta";
    ctx.font = "600 11px IBM Plex Sans, sans-serif";
    const tw = ctx.measureText(label).width + 10;
    const ty = Math.max(rect.top + 4, a.y + 4);
    ctx.fillStyle = hit ? COLORS.zona : "rgba(10,14,20,0.75)";
    ctx.fillRect(a.x - 2, ty, tw, 16);
    ctx.fillStyle = "#fff";
    ctx.fillText(label, a.x + 3, ty + 12);
  }

  function drawBanner(ctx, rect, text) {
    ctx.save();
    ctx.font = "600 13px IBM Plex Sans, sans-serif";
    const tw = ctx.measureText(text).width + 22;
    const x = rect.left + rect.w / 2 - tw / 2;
    const y = rect.top + rect.h - 38;
    ctx.fillStyle = "rgba(231, 76, 60, 0.92)";
    ctx.fillRect(x, y, tw, 26);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, x + 11, y + 17);
    ctx.restore();
  }

  // ── Porta: entrou/saiu ao vivo (pé da caixa dentro do contorno) ───────
  const DOOR_CONFIRM = 2;
  const DOOR_ALERT_COOLDOWN_MS = 4000;
  const DOOR_BANNER_MS = 4000;
  const doorTrack = new Map();
  let doorHot = false;
  let doorBannerUntil = 0;
  let doorBannerText = "";

  function pointInPct(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x;
      const yi = poly[i].y;
      const xj = poly[j].x;
      const yj = poly[j].y;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  let snapCanvas = null;
  function videoSnapshot() {
    try {
      if (!video || video.readyState < 2 || !video.videoWidth) return null;
      snapCanvas = snapCanvas || document.createElement("canvas");
      snapCanvas.width = 960;
      snapCanvas.height = Math.round((960 * video.videoHeight) / video.videoWidth);
      snapCanvas.getContext("2d").drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);
      return snapCanvas.toDataURL("image/jpeg", 0.72);
    } catch (_) {
      return null;
    }
  }

  // imagem do instante da passagem (o frame da última análise TokenHub tem 5–15 s de atraso)
  function postDoorEvent(kind, p) {
    fetch("/api/door-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        direction: kind === "entrou" ? "enter" : "exit",
        trackId: p.trackId,
        action: p.action || "",
        cx: p.x + p.w / 2,
        cy: p.y + p.h,
        image: videoSnapshot(),
      }),
    }).catch(() => {});
  }

  function addDoorLog(kind, p) {
    postDoorEvent(kind, p);
    const list = $("doorLog");
    if (!list) return;
    const empty = list.querySelector(".empty-row");
    if (empty) empty.remove();
    const li = document.createElement("li");
    const t = document.createElement("div");
    t.className = "t";
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    t.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const s = document.createElement("div");
    s.textContent = `${kind === "entrou" ? "⚠ entrou" : "↩ saiu"} · ${personLabel(p)}`;
    li.append(t, s);
    list.prepend(li);
    while (list.children.length > 30) list.removeChild(list.lastChild);
  }

  function updateDoorAlerts() {
    if (!zone || zone.length < 3) return;
    const now = Date.now();
    const seen = new Set();
    let anyInside = false;
    for (const p of motion.list()) {
      if (p.ageSec > 3) continue;
      seen.add(p.trackId);
      // pé OU um pouco acima do pé: quem só atravessa a borda do contorno também conta
      const cx = p.x + p.w / 2;
      const isIn =
        pointInPct(cx, p.y + p.h, zone) || pointInPct(cx, p.y + p.h * 0.8, zone);
      const st = doorTrack.get(p.trackId) || { inside: false, n: 0, lastAlert: 0 };
      if (isIn === st.inside) st.n = 0;
      else st.n += 1;
      if (st.n >= DOOR_CONFIRM) {
        st.inside = isIn;
        st.n = 0;
        if (isIn) {
          if (now - st.lastAlert > DOOR_ALERT_COOLDOWN_MS) {
            st.lastAlert = now;
            addDoorLog("entrou", p);
            doorBannerText = `⚠ ENTROU NA ÁREA RESTRITA · ${personLabel(p)}`;
            doorBannerUntil = now + DOOR_BANNER_MS;
          }
        } else {
          addDoorLog("saiu", p);
        }
      }
      doorTrack.set(p.trackId, st);
      if (st.inside) anyInside = true;
    }
    for (const id of [...doorTrack.keys()]) {
      if (!seen.has(id)) doorTrack.delete(id);
    }
    doorHot = anyInside;
  }

  // Rótulo curto: "#id" (rastreado pelo servidor) ou "P" (detectado só no navegador).
  // Postura fica na lista de eventos, não na caixa.
  function personLabel(p) {
    if (p.local) return "P";
    const tid = Number(p.trackId);
    return Number.isFinite(tid) ? `#${tid}` : "";
  }

  function mergeDisplayPeople() {
    const local = motion.list();
    if (local.length) {
      displayPeople = local.map((p) => {
        const srv = (serverTracks.people || []).find(
          (s) => Number(s.trackId) === Number(p.trackId)
        );
        // não herdar posture stale do servidor se motion está andando
        const action =
          srv && srv.actionFresh !== false && srv.action
            ? srv.action
            : p.action || "";
        return {
          ...p,
          action,
          actionFresh: srv ? srv.actionFresh !== false && !!action : !!action,
          actionAgeSec: srv && srv.actionAgeSec,
          insideZone: srv ? !!srv.insideZone : false,
        };
      });
    } else if (motion.detectorReady) {
      displayPeople = [];
    } else {
      displayPeople = (serverTracks.people || []).filter((p) => p.confirmed !== false);
    }
    const ages = displayPeople
      .map((p) => Number(p.ageSec))
      .filter((n) => Number.isFinite(n));
    lastPosAgeSec = ages.length ? Math.min(...ages) : null;
  }

  // Menu de camadas (pessoas / objetos / área restrita). Escolha salva no navegador.
  const LAYERS_KEY = "tencent-layers-v1";
  const layers = Object.assign(
    { people: true, objects: true, zone: true },
    (() => {
      try {
        return JSON.parse(localStorage.getItem(LAYERS_KEY) || "{}");
      } catch (_) {
        return {};
      }
    })()
  );
  function applyLayerMenu() {
    document.querySelectorAll("#layerMenu .layer").forEach((b) => {
      const on = b.dataset.layer === "diag" ? diagMode : !!layers[b.dataset.layer];
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }
  document.querySelectorAll("#layerMenu .layer").forEach((b) =>
    b.addEventListener("click", () => {
      const k = b.dataset.layer;
      if (k === "diag") {
        diagMode = !diagMode;
        layers.diag = diagMode;
      } else {
        layers[k] = !layers[k];
      }
      try {
        localStorage.setItem(LAYERS_KEY, JSON.stringify(layers));
      } catch (_) {}
      applyLayerMenu();
    })
  );
  applyLayerMenu();

  function paintLiveFixed() {
    syncCanvas(overlay, video);
    const rect = contentRect(video, overlay);
    octx.clearRect(0, 0, overlay.width, overlay.height);

    if (!videoAvailable) {
      octx.fillStyle = "rgba(5,8,12,0.72)";
      octx.fillRect(0, 0, overlay.width, overlay.height);
      octx.fillStyle = "#e8eef6";
      octx.font = "15px IBM Plex Sans, sans-serif";
      octx.fillText("Vídeo indisponível", 16, 36);
      paintCount++;
      return;
    }
    if (!rect.ok) {
      // mídia ainda carregando (sem videoWidth) — não limpa tracks
      paintCount++;
      return;
    }

    if (layers.zone) drawZone(octx, rect, zone, doorHot || !!serverTracks.zoneLiveHit);

    if (!hasFirstBox) {
      paintCount++;
      return;
    }

    // objetos ao vivo (detector local); TokenHub só preenche o que o local não viu
    // Objetos só do detector ao vivo: caixas do TokenHub chegam ~5 s atrasadas.
    // Sem STATIC_CHAIRS sem evidência visual atual (evita cadeira desenhada sobre tela).
    if (layers.objects) {
      const nowPaint = Date.now();
      const objDrawn = [];
      const diagColors = {
        YOLO: "#f5b041",
        COCO: "#58d68d",
        PREV: "#bb8fce",
        STATIC: "#ec7063",
      };
      // prioriza telas (monitor/notebook) com maior score para evitar sobreposição
      const sortedObjs = [...liveObjs].sort(
        (a, b) => (isScreen(b.label) ? 1 : 0) - (isScreen(a.label) ? 1 : 0) || (b.score || 0) - (a.score || 0)
      );
      sortedObjs.forEach((o) => {
        // só desenha objeto confirmado (2+ detecções) e nunca duas caixas da mesma coisa
        if ((o.hits || 1) < 2) return;
        if (objDrawn.some((k) => objSame(k, o))) return;
        objDrawn.push(o);
        const isPrev = nowPaint - (o.seenAt || 0) > 900;
        const src = o.source || "YOLO";
        const origTag = isPrev ? `PREV:${src}` : src;
        const normalColor = o.label === "cadeira" ? COLORS.cadeira : COLORS.monitor;
        const color = diagMode ? (isPrev ? diagColors.PREV : diagColors[src] || normalColor) : normalColor;
        const label = diagMode ? `${o.label} [${origTag}]` : o.label;
        drawBox(octx, rect, o, color, label, { predicted: false, stale: false });
      });
    }

    // Pessoas: ordena (ao vivo primeiro, depois maior) e não desenha caixa
    // quase em cima de outra já desenhada (evita pilha de caixas).
    const drawn = [];
    const ordered = !layers.people ? [] : [...displayPeople].sort(
      (a, b) =>
        (b.live ? 1 : 0) - (a.live ? 1 : 0) || b.w * b.h - a.w * a.h
    );
    ordered.forEach((p) => {
      // só some caixa duplicada do mesmo corpo; pessoa perto/parcialmente atrás de outra continua com caixa
      // (IoU alto, ou uma caixa quase toda dentro da outra com centros quase iguais)
      if (
        drawn.some(
          (q) =>
            iouPct(p, q) >= 0.4 ||
            (overlapMinPct(p, q) >= 0.85 && centerNearPct(p, q) <= 0.35)
        )
      )
        return;
      drawn.push(p);
      const inDoor = doorTrack.get(p.trackId)?.inside;
      const lab = inDoor ? `${personLabel(p)} · PORTA` : personLabel(p);
      drawBox(octx, rect, p, inDoor ? COLORS.zona : COLORS.pessoa, lab, {
        predicted: !!p.predicted && !p.live,
        stale: !!p.stale,
        emphasis: "person",
      });
    });

    if (layers.zone && Date.now() < doorBannerUntil) drawBanner(octx, rect, doorBannerText);

    paintCount++;
    const elapsed = performance.now() - paintWindowStart;
    if (elapsed >= 1000) {
      measuredPaintHz = Math.round((paintCount * 1000) / elapsed);
      paintCount = 0;
      paintWindowStart = performance.now();
    }
  }

  function paintAnalysis() {
    syncCanvas(analysisOverlay, analysisImg);
    const rect = contentRect(analysisImg, analysisOverlay);
    actx.clearRect(0, 0, analysisOverlay.width, analysisOverlay.height);
    if (!lastAnalysis?.detections) return;
    if (!rect.ok) {
      actx.fillStyle = "#e8eef6";
      actx.font = "14px IBM Plex Sans, sans-serif";
      // frame da última análise ainda carregando (não é falha do vídeo)
      actx.fillText("Carregando frame…", 16, 28);
      return;
    }
    if (layers.zone) drawZone(actx, rect, zone, !!lastAnalysis.detections.zoneHit);
    const det = lastAnalysis.detections;
    if (layers.objects)
      (det.objects || []).forEach((o) =>
        drawBox(actx, rect, o, COLORS.objeto, o.label || "objeto", {})
      );
    if (layers.people)
    (det.people || []).forEach((p) => {
      const lab = p.action ? `pessoa · ${p.action}` : "pessoa";
      drawBox(actx, rect, p, COLORS.pessoa, lab, {});
    });
  }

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
      // Segmentos de ~4 s: começar a 1 segmento da borda e acelerar para
      // alcançar o vivo, em vez de atrasar ~20 s como o padrão.
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        liveSyncDurationCount: 1,
        // pula para o vivo se ficar ~2 segmentos (~8 s) atrás
        liveMaxLatencyDurationCount: 2,
        maxLiveSyncPlaybackRate: 1.5,
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        videoAvailable = true;
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        // Erros de rede/mídia são recuperáveis: tenta retomar sem derrubar
        // o vídeo nem mostrar "Vídeo indisponível" (evita piscar a legenda).
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        videoAvailable = false;
        motion.clear();
        playUrl = "";
        setTimeout(() => attachHls(url), 4000);
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
      videoAvailable = true;
      video.play().catch(() => {});
    }
  }

  video.addEventListener("playing", () => {
    videoAvailable = true;
  });
  video.addEventListener("stalled", () => {
    /* keep last boxes briefly */
  });
  video.addEventListener("error", () => {
    videoAvailable = false;
    motion.clear();
  });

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

  function showAnalysisFrame(frame, captionLines) {
    if (!frame?.imageUrl || !frame.id) return;
    analysisImg.hidden = false;
    if (analysisImg.src.indexOf(frame.id) === -1) {
      analysisImg.onerror = () => {
        showCaption(
          $("analysisCaption"),
          "Frame indisponível (arquivo expirado no servidor). Aguardando nova captura…"
        );
      };
      analysisImg.onload = () => paintAnalysis();
      analysisImg.src =
        frame.imageUrl + "?t=" + encodeURIComponent(frame.id);
    }
    $("frameIdChip").textContent = `ID: ${frame.id}`;
    if (frame.capturedAt) {
      $("frameTimeChip").textContent = `Frame ${new Date(
        frame.capturedAt
      ).toLocaleTimeString("pt-BR")}`;
    }
    if (captionLines) {
      showCaption($("analysisCaption"), captionLines.filter(Boolean).join("\n"));
    }
  }

  function applyAnalysis(row) {
    if (!row) return;
    lastAnalysis = row;
    const det = row.detections || {};
    if ((det.people && det.people.length) || (det.objects && det.objects.length)) {
      hasFirstBox = true;
    }
    const lag =
      row.lagMs != null ? `Lag captura→AI: ${Math.round(row.lagMs)} ms` : "";
    showAnalysisFrame(row.frame, [
      det.summary || row.answer || "",
      det.zoneHit
        ? `Zona no frame: HIT (${det.zoneDetail || ""})`
        : "Zona no frame: livre",
      lag,
    ]);
    if (row.lagMs != null) {
      $("lagChip").textContent = `Lag AI: ${Math.round(row.lagMs)}ms`;
    }
  }

  function applyCaptureFallback(cap, errMsg) {
    if (!cap) return;
    // painel direito não pode ficar preto: mostra última captura mesmo sem TokenHub
    showAnalysisFrame(cap, [
      errMsg
        ? `Aguardando TokenHub · ${errMsg}`
        : "Captura recente (ainda sem resposta TokenHub neste frame).",
      "O painel Ao vivo continua com o rastreador local.",
    ]);
  }

  function updateCountChip() {
    const nP = displayPeople.length;
    const nO = liveObjs.length || (serverTracks.objects || []).length;
    const ageTxt =
      Number.isFinite(lastPosAgeSec) ? ` · pos ${lastPosAgeSec.toFixed(1)}s` : "";
    $("countChip").textContent = hasFirstBox
      ? `${nP} pessoa · ${nO} obj · pos ${measuredPosHz || "—"} Hz · paint ${measuredPaintHz || "—"} Hz${ageTxt}`
      : "Aguardando primeira análise";
  }

  async function pollTracks() {
    try {
      const r = await fetch("/api/tracks");
      const t = await r.json();
      serverTracks = t;
      zone = t.zone || zone;
      motion.syncFromServer(t.people || [], t.ts);
      mergeDisplayPeople();
      const nP = t.counts?.people || 0;
      const nO = t.counts?.objects || 0;
      if (nP || nO) hasFirstBox = true;
      setPill(
        $("pillZone"),
        t.zoneLiveHit ? "warn" : "on",
        t.zoneLiveHit
          ? `Zona ao vivo: HIT (${t.zoneLiveDetail || ""})`
          : "Zona ao vivo: livre"
      );
      showCaption(
        $("caption"),
        !videoAvailable
          ? "Vídeo indisponível"
          : hasFirstBox
            ? t.zoneLiveHit
              ? `Ao vivo · porta HIT: ${t.zoneLiveDetail || ""}`
              : `Ao vivo · porta livre · TokenHub ${effectiveIntervalSec}s`
            : null,
        "Aguardando primeira análise"
      );
      updateCountChip();
    } catch (_) {}
  }

  async function motionTick() {
    if (!videoAvailable || video.readyState < 2) return;
    const moved = motion.tick(video);
    updateDoorAlerts();
    if (moved.length) {
      posUpdateCount += moved.length;
      mergeDisplayPeople();
      updateCountChip();
    }
    // Só confirma no servidor o que o detector local valida (lista exibida).
    // Envia mesmo vazio: sala vazia derruba as alucinações do TokenHub.
    const now = Date.now();
    if (motion.detectorReady && now - lastLivePost > 250) {
      lastLivePost = now;
      const confirmed = motion
        .list()
        .filter((p) => !p.local)
        .map((p) => ({ trackId: p.trackId, x: p.x, y: p.y, w: p.w, h: p.h }));
      fetch("/api/tracks/live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ people: confirmed, ts: new Date().toISOString() }),
      }).catch(() => {});
    }
    const elapsed = performance.now() - posWindowStart;
    if (elapsed >= 1000) {
      measuredPosHz = Math.round((posUpdateCount * 1000) / elapsed);
      posUpdateCount = 0;
      posWindowStart = performance.now();
    }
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
    if (s.tracks) {
      serverTracks = s.tracks;
      motion.syncFromServer(s.tracks.people || [], s.tracks.ts);
      mergeDisplayPeople();
    }

    effectiveIntervalSec = s.intervalSec || 2;
    if (
      s.intervalSec &&
      $("intervalSec").value !== String(s.intervalSec) &&
      !intervalExplicit
    ) {
      $("intervalSec").value = String(s.intervalSec);
    }

    if (s.monitoring) {
      $("btnStart").disabled = true;
      $("btnStop").disabled = false;
      const lastFin = s.metrics?.lastAnalyzeFinishedAt || s.lastAnalysis?.ts;
      const ageAi = lastFin
        ? Math.max(0, Math.round((Date.now() - new Date(lastFin).getTime()) / 1000))
        : null;
      const ageTxt = ageAi != null ? ` · última há ${ageAi}s` : "";
      $("aiChip").textContent = s.analyzeBusy
        ? `AI: TokenHub… (${s.inflight || 0}/${s.maxInflight || 4})${ageTxt}`
        : `AI: ativa · ${effectiveIntervalSec}s${ageTxt}`;
      setPill(
        $("pillAi"),
        s.analyzeBusy ? "warn" : ageAi != null && ageAi > 60 ? "warn" : "on",
        s.analyzeBusy
          ? `Análise: TokenHub (${s.inflight || 0} em voo)`
          : `Análise: a cada ${effectiveIntervalSec}s`
      );
    }

    if (s.lastError) {
      $("aiChip").textContent = "AI: erro";
      setPill($("pillAi"), "off", "Análise: erro");
      showCaption($("caption"), "Erro: " + s.lastError);
    }

    if (s.lastAnalysis) {
      applyAnalysis(s.lastAnalysis);
    } else if (s.lastCapture) {
      applyCaptureFallback(
        s.lastCapture,
        s.lastError ? String(s.lastError).slice(0, 140) : ""
      );
    }

    const m = s.metrics || {};
    $("metricsNote").textContent =
      `TokenHub efetivo: ${effectiveIntervalSec}s · inflight ${s.inflight || 0}/${s.maxInflight || 4} · ` +
      `iniciadas ${m.started || 0} · ok ${m.completed || 0} · desc. ${m.discarded || 0} · 429 ${m.http429 || 0} · ` +
      `p50 ${m.latencyP50Ms != null ? Math.round(m.latencyP50Ms) + "ms" : "—"} · ` +
      `p95 ${m.latencyP95Ms != null ? Math.round(m.latencyP95Ms) + "ms" : "—"} · ` +
      `pos ${measuredPosHz || "—"} Hz (idade ${lastPosAgeSec != null ? lastPosAgeSec.toFixed(1) + "s" : "—"}) · ` +
      `paint ${measuredPaintHz || "—"} Hz.`;

    renderFeed(s.history);
    updateCountChip();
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

  (function initIntervalSelect() {
    const sel = $("intervalSec");
    const saved = localStorage.getItem("tb_interval_sec");
    if (
      intervalExplicit &&
      saved &&
      [...sel.options].some((o) => o.value === saved)
    ) {
      sel.value = saved;
    } else if (!intervalExplicit) {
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
    effectiveIntervalSec = body.intervalSec || intervalSec;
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
      videoAvailable = false;
    });

  setInterval(refreshStatus, 4000);
  setInterval(pollTracks, trackPollMs);
  setInterval(motionTick, 100);

  // ── Detector local (COCO-SSD no navegador) ─────────────────────────────
  // Cria caixa para pessoa que o TokenHub ainda não listou (entrou/saiu entre
  // análises). Não substitui o TokenHub: só preenche lacunas do rastreador.
  const LOCAL_DET_MS = 250;
  const LOCAL_DET_MIN_SCORE = 0.32;
  const LOCAL_OBJ_MIN_SCORE = 0.12;
  // cada recorte roda a cada ~2 s; a caixa de objeto precisa sobreviver a esse ciclo
  const OBJ_TTL_MS = 2500;
  // Só o que importa para o monitoramento: cadeira, monitor e notebook.
  const OBJ_PT = { chair: "cadeira", tv: "monitor", laptop: "notebook" };
  const NEW_PERSON_ANALYZE_MS = 15000;
  let lastNewPersonAnalyze = 0;
  let localDetector = null;
  let localDetBusy = false;
  // -1 = frame inteiro; 0..3 = recortes 2×2 (fração x,y do canto superior esquerdo)
  const TILE_SIZE = 0.55;
  const TILES = [
    [0, 0],
    [0.45, 0],
    [0, 0.45],
    [0.45, 0.45],
  ];
  // Recortes ampliados (1.5×) onde as pessoas sentam: cadeira atrás/embaixo de quem
  // está sentado aparece em score alto aqui (0.9+), e fica ~0.15 no frame inteiro.
  // Códigos: -1 = frame inteiro; 0..3 = tiles; -2..-4 = CROPS[0..2] (só cadeira).
  const CROPS = [
    [0.3, 0.45, 0.45, 0.55],
    [0.55, 0.4, 0.35, 0.6],
    [0.0, 0.45, 0.4, 0.55],
    // topo direita: entrada/fundo, onde pessoa em pé some no frame inteiro
    [0.6, 0.0, 0.4, 0.6],
    // centro da sala: cadeira do meio (entre as mesas)
    [0.25, 0.25, 0.5, 0.5],
    // entrada do Office (canto superior esquerdo): pessoas pequenas e distantes, zoom 2×
    [0.0, 0.0, 0.35, 0.5, 2],
    // fundo central (corredor/entrada pelo meio): pessoa em pé pequena
    [0.2, 0.0, 0.3, 0.45, 2],
    // topo-centro (em frente à porta da Copa): grupo de pessoas em pé
    [0.4, 0.0, 0.3, 0.45, 2],
  ];
  // recortes que também detectam pessoa → score mínimo
  const CROP_PERSON_MIN = { 3: 0.45, 5: 0.28, 6: 0.3, 7: 0.32 };
  const CROP_SCALE = 1.5;
  // Pessoas primeiro: frame inteiro a cada 2 passos (~12 Hz de atualização). Recortes
  // (cadeira/monitor fixos e entradas) entram intercalados, cada um ~1×/s.
  const TILE_SEQ = [
    -1, 0, -1, 1, -1, 2, -1, 3,
    -1, -2, -1, -3, -1, -4, -1, -5,
    -1, -6, -1, -7, -1, -8, -1, -9,
  ];
  // Com YOLO cuidando das pessoas, o COCO-SSD só faz objetos (cadeira/monitor/notebook).
  const TILE_SEQ_OBJ = [
    0, -2, 1, -3, 2, -4, 3, -5, -1, -6, -7, -8, -9,
  ];
  let detMode = 0;
  let topCanvas = null;
  let yoloReady = false;

  // Interseção / área da menor caixa: pega caixa parcialmente engolida por outra.
  function overlapMinPct(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const minArea = Math.max(1e-6, Math.min(a.w * a.h, b.w * b.h));
    return inter / minArea;
  }

  function centerNearPct(a, b) {
    const d = Math.hypot(
      a.x + a.w / 2 - (b.x + b.w / 2),
      a.y + a.h / 2 - (b.y + b.h / 2)
    );
    return d / Math.max(a.w, a.h, b.w, b.h, 1);
  }

  function iouPct(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
  }

  function isScreen(label) {
    return label === "monitor" || label === "notebook";
  }

  // Objetos do YOLO: atualiza o que já existe (mesma classe + sobreposição) e cria o resto.
  function mergeYoloObjs(dets, now) {
    applyObjDets(dets, now, "YOLO");
  }

  // Mesma coisa:
  // - mesma classe: IoU >= 0.22 ou overlapMin >= 0.60 (preserva 2 monitores lado a lado);
  // - monitor vs notebook no mesmo equipamento: IoU >= 0.30 ou overlapMin >= 0.65.
  function objSame(a, b) {
    if (a.label === b.label) {
      return iouPct(a, b) >= 0.22 || overlapMinPct(a, b) >= 0.6;
    }
    if (isScreen(a.label) && isScreen(b.label)) {
      return iouPct(a, b) >= 0.3 || overlapMinPct(a, b) >= 0.65;
    }
    return false;
  }

  // COCO e YOLO podem achar o mesmo objeto com caixas levemente diferentes: fica uma só.
  function dedupeLiveObjs(list) {
    const out = [];
    for (const o of list) {
      const k = out.find((k2) => objSame(k2, o));
      if (!k) out.push(o);
      else {
        const hits = Math.max(k.hits || 1, o.hits || 1);
        const keepNew = (o.score || 0) > (k.score || 0) + 0.05 || (o.seenAt > k.seenAt && (o.score || 0) >= (k.score || 0) - 0.05);
        if (keepNew) Object.assign(k, o);
        k.hits = hits;
      }
    }
    return out;
  }

  // Suaviza: mesma classe + sobreposição → atualiza; sem par → nova; expira.
  function mergeLiveObjs(dets, now) {
    applyObjDets(dets, now, "COCO");
  }

  // Objetos (COCO e YOLO passam por aqui):
  // - caixa só aparece após 2 detecções (sem piscar de falso positivo);
  // - movimento suavizado e ignora variações pequenas (sem tremor);
  // - mesmo equipamento nunca ganha "monitor" e "notebook" ao mesmo tempo.
  function applyObjDets(dets, now, source = "YOLO") {
    const used = new Set();
    for (const d of dets) {
      let bi = -1;
      let bv = 0.22;
      liveObjs.forEach((o, i) => {
        if (used.has(i)) return;
        const sameCls = o.label === d.label;
        const bothScr = isScreen(o.label) && isScreen(d.label);
        if (!sameCls && !bothScr) return;
        const v = iouPct(o, d);
        const ov = overlapMinPct(o, d);
        const thresh = sameCls ? 0.22 : 0.3;
        const ovThresh = sameCls ? 0.6 : 0.65;
        if (v >= thresh || ov >= ovThresh) {
          const scoreMatch = Math.max(v, ov * 0.8);
          if (scoreMatch > bv) {
            bv = scoreMatch;
            bi = i;
          }
        }
      });
      if (bi >= 0) {
        used.add(bi);
        const o = liveObjs[bi];
        const change = Math.max(
          Math.abs(d.x - o.x),
          Math.abs(d.y - o.y),
          Math.abs(d.w - o.w),
          Math.abs(d.h - o.h)
        );
        // deadband: só acompanha se a mudança for maior que ~0,3% do frame
        if (change > 0.3) {
          o.x += (d.x - o.x) * 0.25;
          o.y += (d.y - o.y) * 0.25;
          o.w += (d.w - o.w) * 0.25;
          o.h += (d.h - o.h) * 0.25;
        }
        // se o rótulo mudou entre monitor/notebook, só troca se o score novo for maior
        if (o.label !== d.label && (d.score || 0) > (o.score || 0) + 0.05) {
          o.label = d.label;
        }
        o.score = Math.max(o.score || 0, d.score || 0);
        o.source = source;
        o.hits = (o.hits || 1) + 1;
        o.seenAt = now;
      } else {
        liveObjs.push({
          label: d.label,
          x: d.x,
          y: d.y,
          w: d.w,
          h: d.h,
          score: d.score || 0,
          source,
          seenAt: now,
          hits: 1,
        });
        used.add(liveObjs.length - 1);
      }
    }
    liveObjs = dedupeLiveObjs(liveObjs.filter((o) => now - o.seenAt < OBJ_TTL_MS));
  }

  window.__getObjDiag = () => {
    const now = Date.now();
    return {
      ts: now,
      diagMode,
      objects: liveObjs
        .filter((o) => (o.hits || 1) >= 2)
        .map((o) => ({
          label: o.label,
          source: o.source || "YOLO",
          diagOrigin: now - (o.seenAt || 0) > 900 ? `PREV:${o.source || "YOLO"}` : (o.source || "YOLO"),
          x: +o.x.toFixed(1),
          y: +o.y.toFixed(1),
          w: +o.w.toFixed(1),
          h: +o.h.toFixed(1),
          score: +(o.score || 0).toFixed(2),
          hits: o.hits || 1,
          ageMs: now - (o.seenAt || 0),
        })),
    };
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("falha ao carregar " + src));
      document.head.appendChild(s);
    });
  }

  async function loadLocalDetector() {
    try {
      if (!window.tf) {
        await loadScript(
          "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js"
        );
      }
      if (!window.cocoSsd) {
        await loadScript(
          "https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js"
        );
      }
      localDetector = await window.cocoSsd.load({ base: "mobilenet_v2" });
      // só depois de algumas detecções as caixas passam a exigir confirmação do detector
      setTimeout(() => {
        motion.detectorReady = true;
      }, 4000);
    } catch (err) {
      console.warn("detector local:", err && err.message ? err.message : err);
    }
  }

  async function localDetectTick() {
    if (localDetBusy || !localDetector) return;
    if (!videoAvailable || video.readyState < 2) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;
    localDetBusy = true;
    try {
      // Alterna frame inteiro e topo do frame (fundo da sala): o topo entra no
      // modelo com mais resolução, então pessoas e objetos lá no fundo aparecem.
      // Sequência: frame inteiro (pessoas, 2 Hz) intercalado com 4 recortes
      // sobrepostos 2×2 (cada um ~2× mais resolução, para objetos e pessoas de fundo).
      const seq = yoloReady ? TILE_SEQ_OBJ : TILE_SEQ;
      const step = seq[detMode % seq.length];
      detMode = (detMode + 1) % (seq.length * 4);
      let source = video;
      let ox = 0;
      let oy = 0;
      let sw = vw;
      let sh = vh;
      let sc = 1;
      const isCrop = step <= -2;
      let cropRect = null;
      if (step >= 0 || isCrop) {
        let rect;
        if (isCrop) {
          const c = CROPS[-step - 2];
          rect = [c[0], c[1], c[2], c[3]];
          cropRect = rect;
          sc = c[4] || CROP_SCALE;
        } else {
          rect = [TILES[step][0], TILES[step][1], TILE_SIZE, TILE_SIZE];
        }
        ox = Math.round(rect[0] * vw);
        oy = Math.round(rect[1] * vh);
        sw = Math.round(rect[2] * vw);
        sh = Math.round(rect[3] * vh);
        if (!topCanvas) topCanvas = document.createElement("canvas");
        topCanvas.width = Math.round(sw * sc);
        topCanvas.height = Math.round(sh * sc);
        topCanvas.getContext("2d").drawImage(video, ox, oy, sw, sh, 0, 0, topCanvas.width, topCanvas.height);
        source = topCanvas;
      }
      const tDet = performance.now();
      const preds = await localDetector.detect(source, 20, LOCAL_OBJ_MIN_SCORE);
      const detMs = performance.now() - tDet;
      const boxes = [];
      const objs = [];
      for (const p of preds) {
        const [rx, ry, rw, rh] = p.bbox;
        const box = {
          x: ((ox + rx / sc) / vw) * 100,
          y: ((oy + ry / sc) / vh) * 100,
          w: (rw / sc / vw) * 100,
          h: (rh / sc / vh) * 100,
        };
        if (p.class === "person") {
          // com YOLO ativo, pessoa vem só dele (mais preciso e mais rápido)
          if (yoloReady) continue;
          if (p.score < LOCAL_DET_MIN_SCORE) continue;
          // encosto de cadeira vazia com score baixo vira "pessoa" falsa
          if (p.score < 0.6 && STATIC_CHAIRS.some((c) => iouPct(box, c) >= 0.35)) continue;
          if (cropRect) {
            // pessoa só do recorte topo-direita (entrada), com score alto; nos outros
            // recortes o encosto da cadeira vira "pessoa" falsa
            const minScore = CROP_PERSON_MIN[-step - 2];
            if (minScore === undefined || p.score < minScore) continue;
            // no recorte, pessoa cortada pela borda não é confiável: descarta
            const m = 0.4;
            const x0 = cropRect[0] * 100, y0 = cropRect[1] * 100;
            const x1 = x0 + cropRect[2] * 100, y1 = y0 + cropRect[3] * 100;
            if (box.x <= x0 + m || box.y <= y0 + m || box.x + box.w >= x1 - m || box.y + box.h >= y1 - m) continue;
          }
          if (box.w < 0.8 || box.h < 2) continue;
          boxes.push(box);
        } else if (OBJ_PT[p.class] && !(yoloReady && p.class !== "chair")) {
          // com YOLO ativo, monitor/notebook vêm só dele (COCO geraria pilha de caixas)
          if (p.class === "chair") {
            // cadeiras da frente são grandes; limite só contra falso positivo absurdo
            // limiar baixo: cadeiras vazias no meio da sala têm score ~0.2–0.3
            // cadeira vazia atrás da mesa (ex.: vermelha no centro-direita) fica ~0.12–0.2
            if (p.score < 0.12 || box.w < 1.5 || box.w > 35 || box.h > 45 || box.w * box.h > 900) continue;
          } else {
            // monitor/notebook: no fundo (topo do frame) são pequenos; caixa gigante
            // = várias telas juntas (falso positivo)
            if (p.score < 0.22 || box.w < 0.6 || box.h < 1) continue;
            // mesa/parede escura do canto direito vira "monitor" falso
            if (p.class === "tv" && box.x > 86 && box.y < 62) continue;
            // parede acima da ruiva (lado direito): sem monitor ali, só do centro para a esquerda
            if (p.class === "tv" && box.x + box.w / 2 > 76 && box.y + box.h < 66) continue;
            const maxArea = box.y < 35 ? 120 : 450;
            if (box.w > 25 || box.h > 30 || box.w * box.h > maxArea) continue;
          }
          objs.push({ ...box, label: OBJ_PT[p.class], score: p.score });
        }
      }
      const res = motion.applyDetections(boxes, Date.now());
      mergeLiveObjs(objs, Date.now());
      // pessoa nova no detector: pede uma análise agora (identidade/postura do frame atual)
      if (res.added > 0 && !busy && Date.now() - lastNewPersonAnalyze > NEW_PERSON_ANALYZE_MS) {
        lastNewPersonAnalyze = Date.now();
        analyzeOnce();
      }
      const key = step === -1 ? "full" : step >= 0 ? `tile${step}` : `crop${-step - 2}`;
      const st = (window.__detStats = window.__detStats || {});
      st[key] = st[key] || { ticks: 0, persons: 0, objs: 0, raw: 0, msSum: 0 };
      st[key].ticks += 1;
      st[key].msSum += detMs;
      st[key].msAvg = Math.round(st[key].msSum / st[key].ticks);
      st[key].raw += preds.length;
      st[key].persons += boxes.length;
      st[key].objs += objs.length;
      window.__det = { mode: key, live: liveObjs.length };
      if (res.matched || res.added) {
        hasFirstBox = true;
        mergeDisplayPeople();
      }
      if (res.matched || res.added || objs.length) {
        hasFirstBox = true;
        updateCountChip();
      }
    } catch (_) {
      /* frame ainda não pronto */
    } finally {
      localDetBusy = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Pessoas: YOLOv8n (ONNX) no navegador via WebGPU. Bem mais preciso que o COCO-SSD,
  // pega pessoa entrando/pequena/sentada e separa quem está abraçado.
  // ---------------------------------------------------------------------------
  const YOLO_URL = "/models/yolov8n.onnx";
  const YOLO_SIZE = 640;
  const YOLO_MIN_SCORE = 0.38;
  const YOLO_NMS_IOU = 0.6;
  // regiões (fração x,y,w,h do vídeo): frame inteiro intercalado com recortes
  const YOLO_REGIONS = [
    null, [0, 0, 0.55, 0.55],
    null, [0.45, 0, 0.55, 0.55],
    null, [0, 0.45, 0.55, 0.55],
    null, [0.45, 0.45, 0.55, 0.55],
    null, [0, 0, 0.35, 0.5],
    null, [0.2, 0, 0.3, 0.45],
    null, [0.4, 0, 0.3, 0.45],
    null, [0.6, 0, 0.4, 0.6],
  ];
  // Cadeiras de perfil na bancada direita (encosto vazado em tela preta):
  // validadas visualmente pelos pixels escuros do encosto no frame atual.
  const RIGHT_PROFILE_CHAIRS = [
    { x: 82.0, y: 49.0, w: 9.5, h: 18.5 },
    { x: 78.5, y: 61.5, w: 11.0, h: 22.5 },
  ];
  const YOLO_STRONG_SCORE = 0.62;
  const YOLO_NIGHT_MIN_SCORE = 0.5;
  const YOLO_NIGHT_STRONG_SCORE = 0.75;
  const NIGHT_CHROMA_ON = 5;
  const NIGHT_CHROMA_OFF = 9;
  let nightMode = false;
  let yoloPending = [];
  let yoloSession = null;
  let yoloIdx = 0;
  let yoloCanvas = null;
  let yoloCtx = null;
  let yoloBuf = null;
  const yoloStats = (window.__yoloStats = { ticks: 0, ms: 0, persons: 0, backend: "" });

  async function loadYolo() {
    try {
      await loadScript("https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.webgpu.min.js");
      window.ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
      if (!navigator.gpu) throw new Error("WebGPU indisponível");
      yoloSession = await window.ort.InferenceSession.create(YOLO_URL, {
        executionProviders: ["webgpu"],
        graphOptimizationLevel: "all",
      });
      yoloCanvas = document.createElement("canvas");
      yoloCanvas.width = YOLO_SIZE;
      yoloCanvas.height = YOLO_SIZE;
      yoloCtx = yoloCanvas.getContext("2d", { willReadFrequently: true });
      yoloBuf = new Float32Array(3 * YOLO_SIZE * YOLO_SIZE);
      // aquecimento (compila shaders) antes de assumir as pessoas
      await yoloSession.run({
        images: new window.ort.Tensor("float32", yoloBuf, [1, 3, YOLO_SIZE, YOLO_SIZE]),
      });
      yoloStats.backend = "webgpu";
      yoloReady = true;
      motion.detectorReady = true;
    } catch (err) {
      console.warn("YOLO indisponível, mantendo COCO-SSD:", err && err.message ? err.message : err);
    }
  }

  async function yoloTick() {
    if (!yoloReady || !videoAvailable || video.readyState < 2) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;
    const reg = YOLO_REGIONS[yoloIdx];
    yoloIdx = (yoloIdx + 1) % YOLO_REGIONS.length;
    const sx = reg ? Math.round(reg[0] * vw) : 0;
    const sy = reg ? Math.round(reg[1] * vh) : 0;
    const sw = reg ? Math.round(reg[2] * vw) : vw;
    const sh = reg ? Math.round(reg[3] * vh) : vh;
    const sc = Math.min(YOLO_SIZE / sw, YOLO_SIZE / sh);
    const dw = Math.round(sw * sc);
    const dh = Math.round(sh * sc);
    const padX = Math.floor((YOLO_SIZE - dw) / 2);
    const padY = Math.floor((YOLO_SIZE - dh) / 2);
    const t0 = performance.now();
    yoloCtx.fillStyle = "#727272";
    yoloCtx.fillRect(0, 0, YOLO_SIZE, YOLO_SIZE);
    yoloCtx.drawImage(video, sx, sy, sw, sh, padX, padY, dw, dh);
    const d = yoloCtx.getImageData(0, 0, YOLO_SIZE, YOLO_SIZE).data;
    const n = YOLO_SIZE * YOLO_SIZE;
    const f = yoloBuf;
    for (let p = 0, q = 0; p < n; p++, q += 4) {
      f[p] = d[q] / 255;
      f[n + p] = d[q + 1] / 255;
      f[2 * n + p] = d[q + 2] / 255;
    }
    if (!reg) {
      let chroma = 0;
      let cnt = 0;
      for (let y = padY; y < padY + dh; y += 8) {
        for (let x = padX; x < padX + dw; x += 8) {
          const q = (y * YOLO_SIZE + x) * 4;
          chroma += Math.abs(d[q] - d[q + 1]) + Math.abs(d[q + 1] - d[q + 2]);
          cnt++;
        }
      }
      const avgChroma = chroma / Math.max(1, cnt);
      // câmera em IR (P&B) à noite: histerese para não oscilar
      nightMode = nightMode ? avgChroma < NIGHT_CHROMA_OFF : avgChroma < NIGHT_CHROMA_ON;
      window.__nightStats = { avgChroma: Math.round(avgChroma * 10) / 10, nightMode };
    }
    const minScore = nightMode ? YOLO_NIGHT_MIN_SCORE : YOLO_MIN_SCORE;
    const strongScore = nightMode ? YOLO_NIGHT_STRONG_SCORE : YOLO_STRONG_SCORE;
    const out = await yoloSession.run({
      images: new window.ort.Tensor("float32", f, [1, 3, YOLO_SIZE, YOLO_SIZE]),
    });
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
      cands.push({
        score,
        x: ((sx + (cx - w / 2 - padX) / sc) / vw) * 100,
        y: ((sy + (cy - h / 2 - padY) / sc) / vh) * 100,
        w: (w / sc / vw) * 100,
        h: (h / sc / vh) * 100,
      });
    }
    cands.sort((a, b) => b.score - a.score);
    const boxes = [];
    for (const c of cands) {
      if (c.w < 0.8 || c.h < 2) continue;
      // fantasmas típicos: faixa alta e fina (parede/árvore/escuro) e caixinha minúscula
      const pxAspect = (c.h * vh) / Math.max(1e-6, c.w * vw);
      if (pxAspect > 3.1 && c.score < 0.72) continue;
      if (c.w * c.h < 16 && c.score < 0.6) continue;
      if (c.score < 0.55 && STATIC_CHAIRS.some((s) => iouPct(c, s) >= 0.35)) continue;
      if (reg) {
        // pessoa cortada pela borda do recorte não é confiável
        const m = 0.4;
        const x0 = reg[0] * 100, y0 = reg[1] * 100;
        const x1 = x0 + reg[2] * 100, y1 = y0 + reg[3] * 100;
        const cutL = c.x <= x0 + m && x0 > 0;
        const cutT = c.y <= y0 + m && y0 > 0;
        const cutR = c.x + c.w >= x1 - m && x1 < 100;
        const cutB = c.y + c.h >= y1 - m && y1 < 100;
        if (cutL || cutT || cutR || cutB) continue;
      }
      if (boxes.some((b) => iouPct(b, c) > YOLO_NMS_IOU)) continue;
      boxes.push({ x: c.x, y: c.y, w: c.w, h: c.h, score: c.score });
    }
    // Pessoa nova com score médio só vira caixa se aparecer em 2 detecções seguidas
    // (evita encosto de cadeira/reflexo no vidro piscando como "pessoa").
    const nowMs = Date.now();
    // só conta como conhecida a caixa que o detector já confirmou; track do TokenHub
    // sem confirmação pode ser alucinação e não deve "puxar" detecção fraca
    const known = [...motion.local.values()].filter(
      (t) => t.detAt && nowMs - t.detAt <= 5000
    );
    const nextPending = [];
    const passed = [];
    for (const b of boxes) {
      const isKnown = known.some((t) => iouPct(t, b) >= 0.25 || centerNearPct(t, b) <= 0.3);
      if (isKnown || b.score >= strongScore) {
        passed.push(b);
        continue;
      }
      const prev = yoloPending.find((p) => nowMs - p.at <= 1500 && (iouPct(p, b) >= 0.3 || centerNearPct(p, b) <= 0.3));
      if (prev) passed.push(b);
      else nextPending.push({ x: b.x, y: b.y, w: b.w, h: b.h, at: nowMs });
    }
    yoloPending = nextPending.concat(yoloPending.filter((p) => nowMs - p.at <= 1500)).slice(0, 30);
    if (passed.length) {
      const log = (window.__yoloLast = window.__yoloLast || []);
      for (const b of passed) {
        log.push({ t: nowMs, reg: yoloIdx, x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.w.toFixed(1), h: +b.h.toFixed(1), s: +b.score.toFixed(2) });
      }
      if (log.length > 200) log.splice(0, log.length - 200);
    }
    // Objetos no MESMO tensor do YOLO (classes COCO: 56 cadeira, 62 tv, 63 notebook).
    // Cadeira vazia/escura que o COCO-SSD perde ainda é pega aqui.
    const yoloObjs = [];
    for (const oc of [
      { cls: 56, label: "cadeira", min: 0.14 },
      { cls: 62, label: "monitor", min: 0.4 },
      { cls: 63, label: "notebook", min: 0.4 },
    ]) {
      const cand = [];
      const base = (4 + oc.cls) * N;
      for (let j = 0; j < N; j++) {
        const s = data[base + j];
        if (s < oc.min) continue;
        const bw = data[2 * N + j];
        const bh = data[3 * N + j];
        const bx = data[j];
        const by = data[N + j];
        const box = {
          x: ((sx + (bx - bw / 2 - padX) / sc) / vw) * 100,
          y: ((sy + (by - bh / 2 - padY) / sc) / vh) * 100,
          w: (bw / sc / vw) * 100,
          h: (bh / sc / vh) * 100,
        };
        if (oc.label === "cadeira") {
          if (box.w < 1.5 || box.w > 35 || box.h > 45 || box.w * box.h > 900) continue;
        } else {
          if (box.w < 0.6 || box.h < 1 || box.w > 25 || box.h > 30) continue;
          if (box.w * box.h > (box.y < 35 ? 120 : 450)) continue;
          // mesmas proteções de monitor usadas no COCO (parede/mesa escura)
          if (oc.label === "monitor" && box.x > 86 && box.y < 62) continue;
          if (oc.label === "monitor" && box.x + box.w / 2 > 76 && box.y + box.h < 66) continue;
        }
        cand.push({ ...box, score: s, label: oc.label });
      }
      cand.sort((a, b) => b.score - a.score);
      for (const c of cand) {
        if (
          yoloObjs.some((o) => {
            if (o.label === c.label) return iouPct(o, c) > 0.45 || overlapMinPct(o, c) > 0.7;
            if (isScreen(o.label) && isScreen(c.label))
              return iouPct(o, c) > 0.3 || overlapMinPct(o, c) > 0.65;
            return false;
          })
        )
          continue;
        yoloObjs.push(c);
      }
    }
    if (!reg) {
      for (const rc of RIGHT_PROFILE_CHAIRS) {
        if (yoloObjs.some((o) => o.label === "cadeira" && iouPct(o, rc) > 0.3)) continue;
        const x0 = Math.max(0, Math.floor(padX + (rc.x / 100) * dw));
        const y0 = Math.max(0, Math.floor(padY + (rc.y / 100) * dh));
        const x1 = Math.min(YOLO_SIZE, Math.ceil(padX + ((rc.x + rc.w) / 100) * dw));
        const y1 = Math.min(YOLO_SIZE, Math.ceil(padY + ((rc.y + rc.h) / 100) * dh));
        let dark = 0, total = 0;
        for (let py = y0; py < y1; py += 2) {
          for (let px = x0; px < x1; px += 2) {
            const idx = (py * YOLO_SIZE + px) * 4;
            const lum = (d[idx] + d[idx + 1] + d[idx + 2]) / 3;
            if (lum < 65) dark++;
            total++;
          }
        }
        if (total > 0 && dark / total >= 0.14) {
          yoloObjs.push({ ...rc, label: "cadeira", score: 0.45 });
        }
      }
    }
    mergeYoloObjs(yoloObjs, nowMs);
    const res = motion.applyDetections(passed, nowMs);
    if (res.added > 0 && !busy && Date.now() - lastNewPersonAnalyze > NEW_PERSON_ANALYZE_MS) {
      lastNewPersonAnalyze = Date.now();
      analyzeOnce();
    }
    if (res.matched || res.added) {
      hasFirstBox = true;
      mergeDisplayPeople();
      updateCountChip();
    }
    yoloStats.ticks += 1;
    yoloStats.ms += performance.now() - t0;
    yoloStats.persons += boxes.length;
    yoloStats.avgMs = Math.round(yoloStats.ms / yoloStats.ticks);
  }

  async function yoloLoop() {
    try {
      await yoloTick();
    } catch (e) {
      yoloStats.err = String(e && e.message ? e.message : e);
    } finally {
      setTimeout(yoloLoop, yoloReady ? 2 : 400);
    }
  }

  loadLocalDetector();
  loadYolo();
  yoloLoop();
  // Loop encadeado: a próxima detecção começa logo que a atual termina
  // (inferência ~70–110 ms), em vez de esperar um intervalo fixo. Caixa mais velha.
  async function detLoop() {
    try {
      await localDetectTick();
    } finally {
      // objetos são quase estáticos: com YOLO ativo, COCO roda devagar e deixa a GPU para pessoas
      setTimeout(detLoop, yoloReady ? 320 : 0);
    }
  }
  detLoop();
})();
