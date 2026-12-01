# Arquitetura do POC

```
[ Câmera cliente / clip ]
        │
        │  RTMP push (CSS app 33267)  — stream: noxtec-behavior-poc
        ▼
[ Tencent CSS ] ── play HLS (opcional, só pra gente ver)
        │
        │  Opção A: push paralelo RTMP → ISS device
        │  Opção B: ISS puxa / recebe GB/RTMP do edge
        ▼
[ ISS 智能视图计算 ]  +  (opcional) TWeSee
        │
        ├── Visual understanding (prompt)
        ├── Eventos (entrar / pegar / caixa / zona)
        ├── Busca em linguagem natural
        └── Relatório em reports/
```

## Por que sem GPU nossa

ISS/TWeSee rodam AI na nuvem Tencent. A T4 do Live continua só no YOLO Noxtec.

## CSS

- Domínio push (lab atual): `33267.livepush.myqcloud.com`
- Domínio play: `33267.liveplay.myqcloud.com`
- Stream POC: `noxtec-behavior-poc` (não `noxtec-cam01`)

Gerar URLs: `npm run css:urls`
