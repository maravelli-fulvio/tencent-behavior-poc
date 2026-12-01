# Como o mercado faz (e por que ISS pareceu “impossível”)

## Em uma frase

Ninguém no mercado depende de “ligar um produto de vídeo chinês com domínio ICP” para provar comportamento.  
O padrão real é: **stream → pegar frame → perguntar a um VLM → evento JSON**.

## Arquitetura que aparece em Intel / NVIDIA / Azure / retail vendors

```
Câmera (RTSP/HLS)
   │
   ├─ continuamente (barato): YOLO + track + zona  ← isso o Noxtec Live JÁ faz
   │
   └─ sob demanda / a cada N s (caro): Vision Language Model
         “tem alguém na porta? pegou produto? resumo do horário?”
         → JSON / alerta / busca NL
```

Exemplos públicos:

| Quem | Como |
|------|------|
| **Intel retail LP** | YOLO/pose filtra → só frames suspeitos vão no **Qwen2.5-VL** |
| **NVIDIA GTC retail agents** | RTSP → chunk → VLM (vídeo→texto) → LLM resume / busca |
| **Azure Video Indexer** | câmera live → agents com prompt retail → event summary |
| **AWS** | frames/vídeo → Rekognition pathing + (à parte) LLM em texto/frames |
| **Tencent ISS “certo”** | RTMP device → plano de análise → **mesmo VLM por prompt** (produto empacota o pipeline) |

Ou seja: a “mágica de AI” **não** é o ISS. O ISS é um **empacotador** (ingest + storage + schedule + VLM).  
Se o empacotador da conta está trancado (domínio/região), você **pula o empacotador** e chama o VLM direto — é o que o mercado faz no MVP.

## Por que travamos nesta conta

| Camada | Status | Dificuldade real |
|--------|--------|------------------|
| Ter vídeo (CSS `noxtec-behavior-poc`) | OK | Fácil |
| Ter caixas/zona (Noxtec YOLO) | OK (Live separado) | Já existe |
| Pedir “o que a pessoa fez?” a um VLM | **Falta 1 API Key** TokenHub | Fácil (2 cliques no console) |
| ISS device + visual understanding | Bloqueado: DNS/ICP + região VL | **Produto/conta**, não AI |

Não é “AI difícil”. É **onboarding de produto enterprise CN** (domínio com CNAME válido + whitelist de região).  
Para Gustavo, o atalho honesto é o caminho de mercado abaixo.

## Caminho que funciona neste lab (sem ISS)

```
noxtec-cam01 (já no ar)
      │ ffmpeg republish
      ▼
CSS noxtec-behavior-poc
      │ a cada 20–60s: 1 JPEG
      ▼
TokenHub  hy-vision-2.0-instruct   ← única peça que falta (API Key)
      │ prompt de prompts/behavior-pt.json
      ▼
reports/samples/*.json   (“o que aconteceu na cena”)
```

**Já configurado neste lab:** key do `~/.thcli` + host intl  
`https://tokenhub.tencentcloudmaas.com` + modelo `hy4-flash`.

```bash
npm run behavior:once
```
