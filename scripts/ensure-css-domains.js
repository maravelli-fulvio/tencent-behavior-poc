#!/usr/bin/env node
/**
 * Reativa livepush/liveplay se alguém desabilitou no console CSS.
 * Sem isso o HLS devolve 403 e o painel fica preto.
 */
require("./load-env");

async function main() {
  const sid = process.env.TENCENT_SECRET_ID;
  const skey = process.env.TENCENT_SECRET_KEY;
  if (!sid || !skey) {
    console.error("Falta TENCENT_SECRET_ID/KEY");
    process.exit(1);
  }
  const tc = require("tencentcloud-sdk-nodejs");
  const Live = tc.live.v20180801.Client;
  const c = new Live({
    credential: { secretId: sid, secretKey: skey },
    region: process.env.TENCENT_REGION || "ap-singapore",
    profile: { httpProfile: { endpoint: "live.tencentcloudapi.com" } },
  });
  const domains = [
    process.env.CSS_PUSH_DOMAIN || "33267.livepush.myqcloud.com",
    process.env.CSS_PLAY_DOMAIN || "33267.liveplay.myqcloud.com",
  ];
  for (const domain of domains) {
    const before = await c.DescribeLiveDomain({ DomainName: domain });
    const status = before.DomainInfo?.Status;
    // 0 = desabilitado, 1 = habilitado (API Live)
    if (Number(status) === 1) {
      console.log(`${domain}: já ativo`);
      continue;
    }
    await c.EnableLiveDomain({ DomainName: domain });
    console.log(`${domain}: reativado (era status=${status})`);
  }
}

main().catch((e) => {
  console.error(String(e.message || e));
  process.exit(1);
});
