# Checklist console (ordem)

## 0. Conta

- [ ] Conta Tencent com permissão ISS / IoT
- [ ] Região: começar **Guangzhou** (ISS visual understanding aberto lá; outras podem ser whitelist)
- [ ] Empresa autenticada (ISS exige)

## 1. CSS — stream POC

- [ ] Stream name: `noxtec-behavior-poc`
- [ ] `npm run css:urls` → anotar push RTMP + play HLS
- [ ] Push de teste (OBS ou ffmpeg) **sem** parar `noxtec-cam01`

```bash
# Exemplo (preencher secret/time do .env):
# ffmpeg -re -i clip.mp4 -c copy -f flv "rtmp://33267.livepush.myqcloud.com/live/noxtec-behavior-poc?txSecret=...&txTime=..."
```

## 2. ISS — device

- [x] Organização `NoxtecBehaviorPOC` (**1029**) via API `ap-singapore`
- [ ] **Bloqueio:** domínio com NS válido → CNAME push → AddDomain DomainType=1 (+ Cert)
- [ ] Depois: Add device RTMP IPC (API `AddUserDevice` ou console)
- [ ] Confirmar preview ao vivo no ISS
- [ ] Opcional: `npm run iss:bootstrap` para revalidar

## 3. Visual understanding

- [ ] **Bloqueio conta:** VL `UnsupportedRegion` nesta conta — pedir AE
- [ ] Alternativa rápida: TokenHub `hy-vision-2.0-instruct` + `TOKENHUB_API_KEY` nos frames do CSS POC
- [ ] Usar prompts de `prompts/behavior-pt.json`
- [ ] Salvar 5 saídas em `reports/samples/`

## 4. TWeSee (opcional)

- [ ] Docs: https://cloud.tencent.com/document/product/1081/131558
- [ ] Testar eventos: `person_entering_store`, `person_taking_goods`, `person_at_cashier`
- [ ] Testar busca NL: “pessoa na porta branca”

## 5. Entrega Gustavo

- [ ] Preencher `docs/COMPARATIVO_GUSTAVO.md`
- [ ] 3 clips + 3 respostas AI + 1 parágrafo de veredito
