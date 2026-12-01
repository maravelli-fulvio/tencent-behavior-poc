# Arquitetura do POC

## O que testar AGORA (caminho de mercado)

```
[ cam01 CSS ] ──ffmpeg──► [ noxtec-behavior-poc ]
                                │ 1 JPEG
                                ▼
                         [ VLM TokenHub / OpenAI ]
                                │ prompt PT
                                ▼
                         reports/samples/*.json
```

Comando: `npm run behavior:once`  
Doc: [COMO_O_MERCADO_FAZ.md](./COMO_O_MERCADO_FAZ.md)

## Caminho ISS (produto empacotado Tencent — bloqueado nesta conta)

```
[ stream ] → device RTMP ISS → plano VL → resultado
```

Exige domínio+CNAME + VL na região. Ver `reports/STATUS_AUTOMACAO.md`.

## Isolamento

GPU / `render-video-pipeline` / `noxtec-cam01` de produção do Live: **não mexer**.  
Só lemos o HLS do cam01 para republish no stream POC.
