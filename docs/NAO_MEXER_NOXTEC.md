# NÃO MEXER no Noxtec Live

Este POC é independente.

## Proibido neste lab

- SSH / restart em `43.172.171.33` (GPU Live)
- `systemctl restart noxtec-lab`
- Editar `render-video-pipeline/public/lab.js` ou worker YOLO
- Parar `day_monitor` / LaunchAgent `com.noxtec.day-monitor`
- Reusar o mesmo `streamName` de demo se isso derrubar o Live (preferir stream POC)

## Permitido

- Conta Tencent Console (ISS / TWeSee)
- Novo stream CSS `noxtec-behavior-poc`
- Clip/VOD gravado do ambiente (offline)
- Scripts **só** dentro de `tencent-behavior-poc/`
