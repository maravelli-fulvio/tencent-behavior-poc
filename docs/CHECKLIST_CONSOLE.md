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

- [ ] Abrir [console ISS](https://console.cloud.tencent.com/iss)
- [ ] Criar organização
- [ ] Add device: protocolo **RTMP**, tipo **IPC**
- [ ] Copiar URL de push gerada pelo ISS **ou** configurar ingest a partir do CSS (conforme console)
- [ ] Confirmar preview ao vivo no ISS

## 3. Visual understanding

- [ ] Ativar análise / prompt nos trechos ou schedule
- [ ] Usar prompts de `prompts/behavior-pt.json`
- [ ] Salvar 5 saídas em `reports/samples/`

## 4. TWeSee (opcional)

- [ ] Docs: https://cloud.tencent.com/document/product/1081/131558
- [ ] Testar eventos: `person_entering_store`, `person_taking_goods`, `person_at_cashier`
- [ ] Testar busca NL: “pessoa na porta branca”

## 5. Entrega Gustavo

- [ ] Preencher `docs/COMPARATIVO_GUSTAVO.md`
- [ ] 3 clips + 3 respostas AI + 1 parágrafo de veredito
