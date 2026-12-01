# Validação 60s — Render (2s TokenHub)

URL: https://tencent-behavior-poc.onrender.com/

## Contadores (janela ~60s após reset)
- Iniciadas: 32
- Concluídas: 2
- Descartadas: 29 (busy=29, stale=0)
- HTTP 429: 0
- Latência TokenHub p50: 30485 ms
- Latência TokenHub p95: 42829 ms
- Intervalo: 2 s
- Mudanças de posição observadas (poll 5 Hz): 2 (~0.03 Hz)

Alvo: 30 análises iniciadas / 60s. Inflight máx=2 → espera-se ~30 starts; descartes sobem se hy4-flash >4s.

Clip: docs/assets/validation-2s-window.mp4
