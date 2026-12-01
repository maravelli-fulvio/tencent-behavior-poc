# Status automação — tencent-behavior-poc

Data: 2026-12-01 · Conta `1253831162` · **GPU Live Noxtec intocada**

## Feito (API / local)

| Item | Status | Evidência |
|------|--------|-----------|
| Repo isolado + prompts PT | OK | `prompts/behavior-pt.json` |
| CSS URLs `noxtec-behavior-poc` | OK | `npm run css:urls` |
| Republish cam01 → behavior-poc | OK (watchdog `-re`) | `scripts/css-repub.sh` · stream **active** |
| Samples cam01 + behavior | OK | `reports/samples/` |
| ISS org `NoxtecBehaviorPOC` | OK | OrganizationId **`1029`** · região `ap-singapore` |
| ISS DomainRegion / CNAME push | OK | Cluster `141689f9-…` · CNAME `*.push-ivc-cluster-1.ap-singapore.tencentiss.cn` |
| ISS stream auth | OK | Push/Pull secrets existem |

## Bloqueios (conta / produto — não dá para contornar só por API)

1. **ISS AddDomain / device RTMP**  
   - `AddDomain` valida CNAME público.  
   - Todos os domínios DNSPod da conta estão `DNSERROR` (NS reais ≠ DNSPod).  
   - Sem domínio push → `DescribeDeviceRegion=[]` → `AddUserDevice` = `PushDomainNotExist` / `NotFoundCluster`.

2. **ISS Visual Understanding (VL)**  
   - `CreateVLTemplate` → `UnsupportedOperation.UnsupportedRegion` em Singapore e regiões CN testadas nesta conta.

3. **Hunyuan vision (atalho sem ISS)**  
   - Modelos legados (`hunyuan-vision`, `hunyuan-turbos-vision`, …) **offline**.  
   - TokenHub (`hy-vision-2.0-instruct`) exige **API Key** do console TokenHub (SecretKey CAM não autentica).

## O que falta (humano / AE, 15–30 min)

1. Domínio com NS controlável (ou apontar NS de um domínio lab ao DNSPod) → CNAME `iss-push.<domínio>` → `AddDomain` DomainType=1 + Cert → `AddUserDevice` RTMP.  
2. AE: liberar **VL / visual understanding** na região suportada da conta.  
3. Console TokenHub: criar API Key → colar `TOKENHUB_API_KEY` no `.env` → rodar sample P01 na still.

## Comandos úteis

```bash
cd tencent-behavior-poc
npm run probe
npm run css:urls
npm run iss:bootstrap
bash scripts/css-repub.sh   # já pode estar no ar via nohup
```

Play HLS POC: `http://33267.liveplay.myqcloud.com/live/noxtec-behavior-poc.m3u8`
