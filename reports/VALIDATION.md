# Validação — sync CSS + TokenHub + rastreador

Data: 2026-12-01

## O que mudou
- Cada análise grava `frame.id` + `capturedAt` + JPEG em `/api/frames/...`
- Painel: **Ao vivo** (tracks) + **Última análise da IA** (frame exato)
- Rastreador IoU + velocidade entre ciclos TokenHub (`/api/tracks` ~10 Hz)
- Zona da porta persistida em `config/zone-noxtec-cam01.json` (sobrevive reload)
- Objetos filtrados: monitor / notebook / cadeira
- Zona ao vivo geométrica (centro da pessoa no polígono); histórico de entrada guarda imagem

## Medidas (local, 2026-12-01 ~18:00–18:02 UTC)
| Métrica | Valor |
|---|---|
| TokenHub model | `hy4-flash` |
| Tempo análise (captura→resposta) | ~79 s (`lagMs≈78910`) nesta rodada |
| Pessoas no frame | 3 |
| Tracks após ingest | 3 pessoas + objetos estáveis |
| Zone hit no frame | false (porta vazia) |
| Poll `/api/tracks` | cliente a 100 ms; paint rAF (~30–60 Hz UI) |
| Persistência zona | OK após restart (`GET /api/zone`) |

## Relógio câmera vs painel (~34 s)
O timestamp **queimado no vídeo** (OSD da câmera) não é lido via NTP do servidor.
O painel mostra:
- `Painel` = relógio do browser/servidor
- `Frame` = `capturedAt` do JPEG capturado no servidor no instante do ffmpeg

Diferenças de dezenas de segundos entre OSD da câmera e o relógio do painel são esperadas se a câmera estiver com relógio atrasado/adiantado. Isso **não** é o lag TokenHub; o lag AI é `lagMs` / chip “Lag AI”.

## Demo manual sugerida
1. Abrir `/` — até a 1ª resposta: “Aguardando primeira análise”
2. Pessoa levantando / andando: box acompanha via track (predição) até o próximo TokenHub
3. Passar na porta: `Zona ao vivo: HIT` + evento com imagem na lateral
4. Sair da porta: HIT ao vivo some; evento permanece no histórico
5. Recarregar página: polígono da porta restaurado do `config/zone-*.json`

## Gravação
Arquivo: `reports/samples/validation-poc-sync.mp4` (quando gerado neste host)
