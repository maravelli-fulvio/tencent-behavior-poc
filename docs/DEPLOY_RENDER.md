# Deploy Render — ambiente NOVO (repo isolado)

Repo GitHub (separado do Live/GPU):

https://github.com/maravelli-fulvio/tencent-behavior-poc

## Passos

1. Abra https://dashboard.render.com
2. **New → Blueprint** (lê `render.yaml`) **ou** **New → Web Service**
3. Conecte o GitHub e escolha **somente** `maravelli-fulvio/tencent-behavior-poc`
   - NÃO use `render-video-pipeline` / Noxtec Live / GPU
4. Runtime: **Docker**
5. Em Environment → adicione:
   - `TOKENHUB_API_KEY` = (a mesma do `.env` local)
6. Create Web Service / Apply

Health check: `/api/health`  
App: `/` (monitor com caixas)

## Isolamento

- Serviço Render novo: `tencent-behavior-poc`
- Sem variáveis do pipeline GPU
- Stream CSS `noxtec-behavior-poc` (+ fallback leitura `cam01`)
