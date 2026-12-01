#!/usr/bin/env node
/**
 * Gera URLs CSS para o stream POC (não toca noxtec-cam01).
 * Precisa CSS_API_KEY + CSS_API_KEY_EXPIRE no .env (mesmo padrão do lab Noxtec).
 */
const crypto = require("crypto");
require("./load-env");

function die(msg) {
  console.error(msg);
  process.exit(1);
}

const pushDomain = process.env.CSS_PUSH_DOMAIN || "33267.livepush.myqcloud.com";
const playDomain = process.env.CSS_PLAY_DOMAIN || "33267.liveplay.myqcloud.com";
const app = process.env.CSS_APP_NAME || "live";
const stream = process.env.CSS_STREAM_NAME || "noxtec-behavior-poc";
const key = process.env.CSS_API_KEY || "";
const expire = process.env.CSS_API_KEY_EXPIRE || "";

if (!key || !expire) {
  die(
    "Defina CSS_API_KEY e CSS_API_KEY_EXPIRE no .env (chave de autenticação URL do CSS).\n" +
      "Não use o stream noxtec-cam01 neste POC."
  );
}

// txTime = hex unix expiry; txSecret = md5(key + streamName + txTime)
const txTime =
  expire.startsWith("0x") || /^[0-9a-f]+$/i.test(expire)
    ? expire.replace(/^0x/i, "")
    : Number(expire).toString(16);
const txSecret = crypto.createHash("md5").update(key + stream + txTime).digest("hex");
const qs = `txSecret=${txSecret}&txTime=${txTime}`;

const out = {
  streamName: stream,
  isolation: "POC — não é noxtec-cam01 / não mexe na GPU Live",
  obsServer: `rtmp://${pushDomain}/${app}`,
  obsStreamKey: `${stream}?${qs}`,
  pushUrl: `rtmp://${pushDomain}/${app}/${stream}?${qs}`,
  playHls: `https://${playDomain}/${app}/${stream}.m3u8`,
  playHlsHttp: `http://${playDomain}/${app}/${stream}.m3u8`,
};

console.log(JSON.stringify(out, null, 2));
