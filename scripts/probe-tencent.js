#!/usr/bin/env node
/**
 * Probe leve: valida SecretId/Key e tenta DescribeRegions / chamada ISS se SDK permitir.
 * Não toca GPU nem CSS Live.
 */
require("./load-env");

async function main() {
  const sid = process.env.TENCENT_SECRET_ID || "";
  const skey = process.env.TENCENT_SECRET_KEY || "";
  const region = process.env.TENCENT_REGION || "ap-guangzhou";

  const report = {
    at: new Date().toISOString(),
    region,
    hasSecretId: Boolean(sid),
    hasSecretKey: Boolean(skey),
    cssStream: process.env.CSS_STREAM_NAME || "noxtec-behavior-poc",
    isolation: "OK — script só lê .env deste POC",
    steps: [],
  };

  if (!sid || !skey) {
    report.steps.push({
      ok: false,
      step: "credentials",
      detail: "Preencha TENCENT_SECRET_ID / TENCENT_SECRET_KEY no .env",
    });
    console.log(JSON.stringify(report, null, 2));
    process.exit(2);
  }

  try {
    const tencentcloud = require("tencentcloud-sdk-nodejs");
    // CVM DescribeRegions é um smoke-test universal de auth
    const CvmClient = tencentcloud.cvm.v20170312.Client;
    const cvm = new CvmClient({
      credential: { secretId: sid, secretKey: skey },
      region,
      profile: { httpProfile: { endpoint: "cvm.tencentcloudapi.com" } },
    });
    const regions = await cvm.DescribeRegions({});
    report.steps.push({
      ok: true,
      step: "auth_cvm_DescribeRegions",
      detail: `regiões=${(regions.RegionSet || []).length}`,
    });
  } catch (err) {
    report.steps.push({
      ok: false,
      step: "auth_cvm_DescribeRegions",
      detail: String(err.message || err).slice(0, 240),
    });
  }

  // ISS: tentar carregar cliente se existir no SDK
  try {
    const tencentcloud = require("tencentcloud-sdk-nodejs");
    const IssClient =
      (tencentcloud.iss && tencentcloud.iss.v20230517 && tencentcloud.iss.v20230517.Client) ||
      null;
    if (!IssClient) {
      report.steps.push({
        ok: true,
        step: "iss_sdk",
        detail: "Cliente ISS não embutido nesta versão do SDK — use console + API Explorer",
      });
    } else {
      const iss = new IssClient({
        credential: { secretId: sid, secretKey: skey },
        region,
        profile: { httpProfile: { endpoint: "iss.tencentcloudapi.com" } },
      });
      try {
        const org = await iss.DescribeOrganization({});
        report.steps.push({
          ok: true,
          step: "iss_DescribeOrganization",
          detail: JSON.stringify(org).slice(0, 200),
        });
      } catch (e2) {
        report.steps.push({
          ok: false,
          step: "iss_DescribeOrganization",
          detail:
            String(e2.message || e2).slice(0, 240) +
            " — comum: produto não aberto / whitelist / região",
        });
      }
    }
  } catch (err) {
    report.steps.push({
      ok: false,
      step: "iss_sdk_load",
      detail: String(err.message || err).slice(0, 240),
    });
  }

  report.next = [
    "Abrir console ISS e solicitar abertura se necessário",
    "npm run css:urls e push OBS no stream POC",
    "Rodar prompts/behavior-pt.json na visual understanding",
    "Preencher docs/COMPARATIVO_GUSTAVO.md",
  ];

  console.log(JSON.stringify(report, null, 2));
  const failed = report.steps.some((s) => s.ok === false && s.step.startsWith("auth_"));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
