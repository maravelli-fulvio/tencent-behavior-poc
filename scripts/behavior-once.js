#!/usr/bin/env node
/**
 * Caminho de mercado (MVP): 1 frame do CSS POC (ou still local) → VLM → JSON.
 * Provedores (nessa ordem):
 *   1) TOKENHUB_API_KEY  → https://tokenhub.tencentcloudmaas.com (intl; default model hy4-flash)
 *   2) OPENAI_API_KEY    → api.openai.com (gpt-4o-mini / OPENAI_VISION_MODEL)
 *
 * Não usa GPU Noxtec. Não precisa de ISS.
 */
require("./load-env");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const samples = path.join(root, "reports", "samples");
fs.mkdirSync(samples, { recursive: true });

function grabFrame() {
  const out = path.join(samples, `live_${Date.now()}.jpg`);
  const hls =
    process.env.BEHAVIOR_HLS ||
    "http://33267.liveplay.myqcloud.com/live/noxtec-behavior-poc.m3u8";
  const r = spawnSync(
    "ffmpeg",
    ["-y", "-i", hls, "-update", "1", "-frames:v", "1", "-q:v", "3", out],
    { encoding: "utf8" }
  );
  if (r.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 1000) {
    return out;
  }
  const fallback = path.join(samples, "behavior_still.jpg");
  const cam = path.join(samples, "cam01_still_20261201_121842.jpg");
  if (fs.existsSync(fallback) && fs.statSync(fallback).size > 1000) return fallback;
  if (fs.existsSync(cam)) return cam;
  throw new Error(
    "Não consegui frame do HLS (stream POC offline?) e não há still em reports/samples/. Rode: npm run css:repub"
  );
}

function loadPrompt() {
  const id = process.env.BEHAVIOR_PROMPT_ID || "P01_resumo_cena";
  const pack = JSON.parse(
    fs.readFileSync(path.join(root, "prompts", "behavior-pt.json"), "utf8")
  );
  const p = pack.prompts.find((x) => x.id === id) || pack.prompts[0];
  return p;
}

async function callTokenHub(imgPath, promptText) {
  const key = process.env.TOKENHUB_API_KEY;
  if (!key) return null;
  const b64 = fs.readFileSync(imgPath).toString("base64");
  // Nesta conta intl o host é tencentcloudmaas.com (não tencentmaas.com).
  // hy-vision-* não está deployado; hy4-flash aceita image_url.
  const model = process.env.TOKENHUB_VISION_MODEL || "hy4-flash";
  const base = (
    process.env.TOKENHUB_BASE_URL || "https://tokenhub-intl.tencentcloudmaas.com"
  ).replace(/\/$/, "");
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
            { type: "text", text: promptText },
            {
              type: "image_url",
              image_url: { url: "data:image/jpeg;base64," + b64 },
            },
          ],
        },
      ],
    }),
  });
  const raw = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { raw };
  }
  return {
    provider: "tokenhub",
    model,
    status: res.status,
    answer:
      parsed?.choices?.[0]?.message?.content ||
      parsed?.error?.message ||
      raw.slice(0, 500),
    raw: parsed,
  };
}

async function callOpenAI(imgPath, promptText) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const b64 = fs.readFileSync(imgPath).toString("base64");
  const model = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
  const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(
    /\/$/,
    ""
  );
  const res = await fetch(base + "/chat/completions", {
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
            { type: "text", text: promptText },
            {
              type: "image_url",
              image_url: { url: "data:image/jpeg;base64," + b64 },
            },
          ],
        },
      ],
    }),
  });
  const raw = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { raw };
  }
  return {
    provider: "openai_compatible",
    model,
    status: res.status,
    answer:
      parsed?.choices?.[0]?.message?.content ||
      parsed?.error?.message ||
      raw.slice(0, 500),
    raw: parsed,
  };
}

async function main() {
  const prompt = loadPrompt();
  console.log("Prompt:", prompt.id, "—", prompt.title);

  if (!process.env.TOKENHUB_API_KEY && !process.env.OPENAI_API_KEY) {
    console.error(`
========================================
FALTA A ÚNICA PEÇA PARA A AI RESPONDER
========================================
O vídeo já existe. Falta a chave do VLM.

Opção A (Tencent — preferida pro Gustavo):
  1. Abra https://console.cloud.tencent.com/tokenhub/apikey
  2. Crie uma API Key
  3. No arquivo .env deste POC, adicione:
       TOKENHUB_API_KEY=sua_key_aqui
  4. Rode de novo: npm run behavior:once

Opção B (qualquer OpenAI-compatible):
       OPENAI_API_KEY=...
       OPENAI_VISION_MODEL=gpt-4o-mini   # opcional

ISS NÃO é necessário para este teste.
`);
    process.exit(2);
  }

  console.log("Capturando frame…");
  const img = grabFrame();
  console.log("Frame:", img);

  let result =
    (await callTokenHub(img, prompt.text)) ||
    (await callOpenAI(img, prompt.text));

  const out = {
    ts: new Date().toISOString(),
    promptId: prompt.id,
    image: img,
    ...result,
  };
  const outPath = path.join(samples, `behavior_${Date.now()}.json`);
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log("\n--- RESPOSTA ---\n");
  console.log(out.answer);
  console.log("\nSalvo:", outPath);
  if (out.status && out.status >= 400) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
