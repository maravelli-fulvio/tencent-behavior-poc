#!/usr/bin/env node
/**
 * Sample P01 via TokenHub (hy-vision-2.0-instruct).
 * Requer TOKENHUB_API_KEY no .env (console TokenHub — não é o SecretKey CAM).
 */
require("./load-env");
const fs = require("fs");
const path = require("path");

async function main() {
  const key = process.env.TOKENHUB_API_KEY;
  if (!key) {
    console.error("Defina TOKENHUB_API_KEY no .env (console TokenHub).");
    process.exit(1);
  }
  const img =
    process.argv[2] ||
    path.join(__dirname, "..", "reports", "samples", "behavior_still.jpg");
  if (!fs.existsSync(img)) {
    console.error("Imagem não encontrada:", img);
    process.exit(1);
  }
  const prompts = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "prompts", "behavior-pt.json"), "utf8")
  );
  const prompt = prompts.prompts[0].text;
  const b64 = fs.readFileSync(img).toString("base64");
  const body = {
    model: process.env.TOKENHUB_VISION_MODEL || "hy4-flash",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: { url: "data:image/jpeg;base64," + b64 },
          },
        ],
      },
    ],
  };
  const base = (
    process.env.TOKENHUB_BASE_URL || "https://tokenhub-intl.tencentcloudmaas.com"
  ).replace(/\/$/, "");
  const res = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const outPath = path.join(
    __dirname,
    "..",
    "reports",
    "samples",
    "tokenhub-P01.json"
  );
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      { status: res.status, image: img, prompt, raw: safeJson(text) },
      null,
      2
    )
  );
  console.log(text.slice(0, 2000));
  console.log("\nWrote", outPath);
}

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
