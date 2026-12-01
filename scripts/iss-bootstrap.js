#!/usr/bin/env node
/**
 * Automatiza o que a API ISS permite nesta conta (ap-singapore).
 * NÃO toca GPU/Live Noxtec.
 *
 * Já faz: org, DescribeDomainRegion/CNAME, tentativa AddDomain/AddUserDevice/VL.
 * Bloqueios conhecidos (2026-12-01):
 *  - AddDomain exige CNAME público resolvendo → DNSPod da conta está DNSERROR
 *  - DescribeDeviceRegion vazio até existir domínio push
 *  - CreateVLTemplate: UnsupportedRegion em SG (e outras regiões testadas)
 */
require("./load-env");
const fs = require("fs");
const path = require("path");
const tc = require("tencentcloud-sdk-nodejs");

const REGION = process.env.TENCENT_REGION || "ap-singapore";
const ORG_NAME = process.env.ISS_ORG_NAME || "NoxtecBehaviorPOC";
const outDir = path.join(__dirname, "..", "reports");
fs.mkdirSync(outDir, { recursive: true });

function client() {
  return new tc.iss.v20230517.Client({
    credential: {
      secretId: process.env.TENCENT_SECRET_ID,
      secretKey: process.env.TENCENT_SECRET_KEY,
    },
    region: REGION,
    profile: { httpProfile: { endpoint: "iss.tencentcloudapi.com" } },
  });
}

async function ensureOrg(c) {
  const list = await c.DescribeOrganization({});
  const found = (list.Data || []).find((o) => o.Name === ORG_NAME);
  if (found) return found;
  const created = await c.AddOrganization({ Name: ORG_NAME, ParentId: "0" });
  return created.Data;
}

async function main() {
  if (!process.env.TENCENT_SECRET_ID || !process.env.TENCENT_SECRET_KEY) {
    console.error("Falta TENCENT_SECRET_ID/KEY no .env");
    process.exit(1);
  }
  const c = client();
  const report = { ts: new Date().toISOString(), region: REGION, steps: [] };

  const org = await ensureOrg(c);
  report.org = org;
  report.steps.push(`org=${org.OrganizationId}`);

  const domReg = await c.DescribeDomainRegion({});
  report.domainRegion = domReg.Data || [];
  const clusterId =
    process.env.ISS_CLUSTER_ID ||
    (report.domainRegion[0] && report.domainRegion[0].Value) ||
    "";
  report.clusterId = clusterId;

  try {
    report.deviceRegion = (await c.DescribeDeviceRegion({})).Data || [];
  } catch (e) {
    report.deviceRegionErr = e.code + " " + e.message;
  }

  try {
    report.cnamePush = (
      await c.DescribeCNAME({ ClusterId: clusterId, DomainType: 1 })
    ).Data;
  } catch (e) {
    report.cnamePushErr = e.code + " " + e.message;
  }

  try {
    report.streamAuth = (await c.DescribeStreamAuth({})).Data;
  } catch (e) {
    report.streamAuthErr = e.code + " " + e.message;
  }

  // Device (falha esperado sem push domain)
  if (clusterId && org.OrganizationId) {
    try {
      report.device = (
        await c.AddUserDevice({
          Name: "noxtec-behavior-poc-rtmp",
          AccessProtocol: 1,
          Type: 1,
          OrganizationId: String(org.OrganizationId),
          ClusterId: clusterId,
          AppName: "live",
          StreamName: "iss-behavior-poc",
          Description: "POC Gustavo — auto bootstrap",
        })
      ).Data;
      report.steps.push("device=ok");
    } catch (e) {
      report.deviceErr = { code: e.code, message: e.message };
      report.steps.push(`device=${e.code}`);
    }
  }

  // VL (falha esperado em SG)
  try {
    const prompts = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "prompts", "behavior-pt.json"), "utf8")
    );
    const times = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
      BeginTime: "00:00:00",
      EndTime: "23:59:59",
      WeekDay: d,
    }));
    report.vl = (
      await c.CreateVLTemplate({
        AIModel: "ivc-vl-1.0",
        Name: "poc_resumo_cena",
        Prompt: prompts.prompts[0].text,
        AnalysisMode: "image",
        Times: times,
        Describe: prompts.prompts[0].title,
        ImageConfig: { Type: 1, Interval: 10 },
      })
    ).Data;
    report.steps.push("vl=ok");
  } catch (e) {
    report.vlErr = { code: e.code, message: e.message };
    report.steps.push(`vl=${e.code}`);
  }

  report.blockers = [];
  if (!report.deviceRegion || report.deviceRegion.length === 0) {
    report.blockers.push(
      "DescribeDeviceRegion vazio — precisa AddDomain (push) com CNAME público válido"
    );
  }
  if (report.deviceErr) {
    report.blockers.push(`AddUserDevice: ${report.deviceErr.code}`);
  }
  if (report.vlErr) {
    report.blockers.push(`VL: ${report.vlErr.code} ${report.vlErr.message}`);
  }
  report.blockers.push(
    "DNS: domínios na conta DNSPod estão DNSERROR (NS não apontam ao DNSPod) → AddDomain NoMatchedCname"
  );
  report.blockers.push(
    "Hunyuan vision legado offline → TokenHub (hy-vision-2.0-instruct) precisa API Key do console"
  );

  const file = path.join(outDir, "iss-bootstrap-latest.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log("\nWrote", file);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
