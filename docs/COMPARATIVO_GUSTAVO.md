# Comparativo para Gustavo

| Pergunta de negócio | Noxtec Live (YOLO hoje) | Este POC (CSS + TokenHub Tencent) | ISS/TWeSee produto |
|---------------------|-------------------------|-----------------------------------|--------------------|
| Tem pessoa na cena? | Caixa + track | Caixa + label (VLM) | Bloqueado (device) |
| Objetos | Caixa | Caixa monitor/notebook/cadeira | Bloqueado |
| Área restrita | Zona pé + hit | Zona porta + zoneHit AI | Bloqueado |
| O que a pessoa fez? | Não | Resumo NL + action | Bloqueado (VL região) |
| GPU nova? | T4 já existe | **Não** — AI nuvem | Não |
| Serve pro Gustavo? | Caixas/zona | **Sim — monitoramento + AI** | Ainda não nesta conta |

## Como abrir

```bash
cd tencent-behavior-poc && npm start
```

→ **http://127.0.0.1:8788** → **Iniciar monitoramento**

## Honestidade

ISS/YouMall/TWeSee “caixa fechada” ainda não ligam nesta conta (DNS/CNAME + VL).  
O POC usa o mesmo tipo de recurso Tencent que o mercado usa no MVP: **stream + VLM cloud** para pessoas/objetos/zona/comportamento.
