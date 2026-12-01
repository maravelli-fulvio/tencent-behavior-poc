# Tencent Behavior POC (Gustavo)

POC **paralelo** para validar AIs oficiais da Tencent Cloud em **comportamento via câmera** (entender cena, não só desenhar caixa).

## Isolamento (obrigatório)

| Ambiente | Caminho | Status |
|----------|---------|--------|
| **Noxtec Live + YOLO GPU** | `../render-video-pipeline` + CVM `43.172.171.33` | **NÃO MEXER** |
| **Este POC** | `tencent-behavior-poc` | Lab novo |

Não usa a GPU T4 do Live. Não reinicia `noxtec-lab`. Não altera `lab.js` / day_monitor.

## Objetivo (1 frase pro Gustavo)

Validar se **TWeSee / 智能视图计算 (ISS)** respondem “o que o cliente fez na loja” (entrar, ficar na porta, pegar produto, resumo do horário) melhor que detecção YOLO pura.

## Stack alvo

1. **CSS** — segundo stream (ex. `noxtec-behavior-poc`) ou clip gravado do `noxtec-cam01`
2. **ISS** — ingest RTMP/GB + storage + **visual understanding por prompt**
3. **TWeSee** (opcional) — eventos/resumo/busca em linguagem natural (IoT)
4. **YouMall** — só se AE confirmar venda LATAM (fluxo/heatmap/trajeto)

## Quick start

```bash
cd tencent-behavior-poc
cp .env.example .env   # preencher SecretId/SecretKey + CSS
npm install
npm run probe          # checa credenciais / região
npm run css:urls       # gera push/play do stream POC
npm run prompts:list   # lista prompts de comportamento
```

Depois: abrir console ISS → adicionar device RTMP → push CSS → rodar prompts em `prompts/behavior-pt.json`.

## Docs

- [docs/ARQUITETURA.md](docs/ARQUITETURA.md)
- [docs/CHECKLIST_CONSOLE.md](docs/CHECKLIST_CONSOLE.md)
- [docs/COMPARATIVO_GUSTAVO.md](docs/COMPARATIVO_GUSTAVO.md)
- [docs/NAO_MEXER_NOXTEC.md](docs/NAO_MEXER_NOXTEC.md)

## Links Tencent

- [ISS / 智能视图计算](https://cloud.tencent.com/product/iss)
- [TWeSee](https://cloud.tencent.com/document/product/1081/131558)
- [IoT Video indústria](https://cloud.tencent.com/product/iot-video-industry)
- Case Yonghui: https://cloud.tencent.com/customer/yonghui
