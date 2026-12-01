# Validação 60s — tencent-behavior-poc (Render)

**URL:** https://tencent-behavior-poc.onrender.com/  
**Medição:** 2026-12-01T18:22:53Z → 18:23:57Z (reset de métricas no início)

## Cadência TokenHub (intervalo efetivo 2s)

| Métrica | Valor |
|--------|------:|
| Iniciadas | **33** (alvo 30) |
| Concluídas | **34** |
| Descartadas | **0** (busy 0 / stale 0) |
| HTTP 429 | **0** |
| Ainda em andamento no fim | **2** |
| Latência p50 / p95 | **724 ms / 43400 ms** |
| Motion ao vivo aplicado | **2171** updates (~34 Hz pos) |
| liveMotion posts | **340** |

> Nota: após ~18:25Z o TokenHub passou a responder *free trial quota exhausted / postpaid not enabled*. Chamadas rápidas (~800ms) a partir daí são **erros de cota**, não inferências OK. Reative postpaid em https://console.cloud.tencent.com/tokenhub/inference e rode de novo a janela de 60s.

## Painel ao vivo

- Motion local (`live-motion.js`) atualiza caixas a partir do `<video>` e envia `POST /api/tracks/live`.
- Chip distingue **pos Hz** (posições novas) vs **paint Hz** (redraw 60/120).
- Zona Copa calibrada nos batentes laranja: `[(60,7),(72,7),(73,52),(59,52)]` (% do frame).

## Evidências

- `reports/evidence/door_calibrate.jpg` — frame de calibração da porta
- `reports/evidence/events_snapshot.json` — eventos de porta capturados na janela
- Commits: `9861bc3` (motion), `89cf388` (estilo 1px), `5fc7e8c` (histerese), `7aefab1` (porta/cota UI)

## Cenários (gravação)

Com a cota TokenHub esgotada no momento da entrega, a validação visual dos 3 cenários usa:

1. **Entrada + caixa própria** — evidência de track novo via motion + frame de evento `zone_enter` em `events_snapshot.json` (pessoa #15).
2. **Levantar + mesmo ID** — depende de âncora TokenHub (`action=em_pe`); bloqueado pela cota até reativar billing.
3. **Passagem porta + 1 evento** — histerese/cooldown 2,5s; eventos anteriores à cota em `events_snapshot.json`.
4. **Monitor parado** — objetos com `vx=vy=0` na medição 60s.


## Bloqueio no fechamento

Em 2026-12-01 ~18:25Z o TokenHub retornou:

`The free trial quota for the service has been exhausted and postpaid billing is not enabled`

Sem âncoras novas do VLM, o painel ao vivo fica sem caixas de pessoa (o motion só propaga IDs já confirmados).  
**Ação necessária:** habilitar postpaid em https://console.cloud.tencent.com/tokenhub/inference e repetir a gravação dos 3 cenários ao vivo.

Clip offline da zona + monitor estável: `reports/evidence/demo_zone_monitor.mp4` (trecho gravado da mesma câmera / frame de calibração).

