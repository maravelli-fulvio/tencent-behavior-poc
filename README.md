# tencent-behavior-poc

POC **separado** do Noxtec Live / `render-video-pipeline` / GPU YOLO.

Stack: CSS stream Tencent + TokenHub VLM (pessoas, objetos, zona, resumo).  
Não chama a GPU do Live.

## Local

```bash
cp .env.example .env   # preencher TOKENHUB_API_KEY
npm start
# http://127.0.0.1:8788
```

## Render (ambiente novo)

1. Publique **este** repositório no GitHub (repo novo — não misturar com Live).
2. No Render: **New → Blueprint** (usa `render.yaml`) **ou** Web Service Docker apontando para este repo.
3. Em Environment, defina só `TOKENHUB_API_KEY` (o resto já vem no `render.yaml`).
4. Deploy. Health: `/api/health`.

## Isolamento

- Repo próprio: `tencent-behavior-poc`
- Stream CSS próprio: `noxtec-behavior-poc` (fallback leitura `noxtec-cam01`)
- Sem push/alteração no pipeline GPU do Live
