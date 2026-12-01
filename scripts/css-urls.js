#!/usr/bin/env node
/**
 * Gera URLs CSS para o stream POC via API Live (DescribeLivePushAuthKey).
 * Stream padrão: noxtec-behavior-poc — NÃO usa noxtec-cam01.
 */
const crypto = require("crypto");
require("./load-env");

function md5(s) {
  return crypto.createHash("md5").update(String(s), "utf8").digest("hex");
}

function txExpiry(hours) {
  const h = Number(hours || process.env.CSS_URL_HOURS || 24 * 90);
  return Math.floor(Date.now() / 1000 + h * 3600).toString(16);
}

async function main() {
  const sid = process.env.TENCENT_SECRET_ID;
  const skey = process.env.TENCENT_SECRET_KEY;
  const region = process.env.TENCENT_REGION || "ap-singapore";
  const pushDomain = process.env.CSS_PUSH_DOMAIN || "33267.livepush.myqcloud.com";
  const playDomain = process.env.CSS_PLAY_DOMAIN || "33267.liveplay.myqcloud.com";
  const app = process.env.CSS_APP_NAME || "live";
  const stream = process.env.CSS_STREAM_NAME || "noxtec-behavior-poc";

  if (!sid || !skey) {
    console.error("Defina TENCENT_SECRET_ID / TENCENT_SECRET_KEY no .env");
    process.exit(1);
  }
  if (stream === "noxtec-cam01") {
    console.error("Recusado: use CSS_STREAM_NAME diferente de noxtec-cam01");
    process.exit(1);
  }

  const tencentcloud = require("tencentcloud-sdk-nodejs");
  const LiveClient = tencentcloud.live.v20180801.Client;
  const live = new LiveClient({
    credential: { secretId: sid, secretKey: skey },
    region,
    profile: { httpProfile: { endpoint: "live.tencentcloudapi.com" } },
  });

  const [pushAuth, playAuth] = await Promise.all([
    live.DescribeLivePushAuthKey({ DomainName: pushDomain }),
    live.DescribeLivePlayAuthKey({ DomainName: playDomain }),
  ]);

  const pushInfo = pushAuth.PushAuthKeyInfo || {};
  const playInfo = playAuth.PlayAuthKeyInfo || {};
  const pushOn = Number(pushInfo.Enable) === 1;
  const playOn = Number(playInfo.Enable) === 1;
  const pushKey = pushInfo.MasterAuthKey || "";
  const playKey = playInfo.AuthKey || "";
  const txTime = txExpiry();

  const streamKey =
    pushOn && pushKey
      ? `${stream}?txSecret=${md5(pushKey + stream + txTime)}&txTime=${txTime}`
      : stream;
  const pushBase = `rtmp://${pushDomain}/${app}`;
  let playHls = `https://${playDomain}/${app}/${stream}.m3u8`;
  if (playOn && playKey) {
    playHls += `?txSecret=${md5(playKey + stream + txTime)}&txTime=${txTime}`;
  }

  const out = {
    isolation: "POC — stream separado; GPU Live intocada",
    streamName: stream,
    expiresAt: new Date(parseInt(txTime, 16) * 1000).toISOString(),
    obsServer: pushBase,
    obsStreamKey: streamKey,
    pushUrl: `${pushBase}/${streamKey}`,
    playHls,
    playHlsHttp: playHls.replace("https://", "http://"),
    pushAuthEnabled: pushOn,
    playAuthEnabled: playOn,
  };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(String(e.message || e));
  process.exit(1);
});
