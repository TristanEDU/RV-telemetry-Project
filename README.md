# RV Telemetry

Local-first telemetry hub and dashboard for the Holiday Rambler bench prototype. It currently simulates an engine node; no vehicle wiring or sensor interface is included.

## Run on the Mac

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The hub runs at `http://127.0.0.1:8787`; its SQLite database is created under `apps/hub/data/` when started through the workspace script.

Use the simulator controls to exercise normal driving, warm-up, high-load climbing, low oil pressure, a sensor disconnect, and a node restart. The dashboard consumes the hub WebSocket, while REST endpoints remain available for troubleshooting and future clients.

## Contracts and local API

The future engine node sends a JSON payload followed by a tab, uppercase CRC-16/CCITT-FALSE checksum, and newline. The hub validates the checksum and schema before it writes a hub-observed timestamp.

```text
{"schemaVersion":1,"nodeId":"engine-sim-01",...}\tABCD\n
```

- `GET /api/health` - service, simulator, and storage health.
- `GET /api/telemetry/latest` - current sensor values and severity.
- `GET /api/telemetry?sensorId=...&from=...&to=...&interval=raw|minute|hour` - history.
- `GET /api/alerts` and `GET /api/runtime` - current abnormal states and runtime sessions.
- `POST /api/simulator/scenario` with `{ "scenario": "climb" }` - developer simulator control.
- `GET /api/export.csv?from=...&to=...` - raw-sample export.
- `GET /ws` - live telemetry, alert, and simulator events.

The simulated alert limits and runtime debounce are explicitly test defaults. They are not installed driving limits and must be calibrated against actual sensors and independent references.

## Clean Pi deployment

1. Use Raspberry Pi Imager to create a new **Raspberry Pi OS Lite 64-bit** card. Preserve the current card untouched.
2. Set hostname `rv-hub`, configure Ethernet and SSH keys in Imager, apply system updates, and install a current ARM64 Node.js 24 release.
3. Copy this repository to `/opt/rv-telemetry`, then run `sudo ./scripts/provision-pi.sh`.
4. Review `/etc/systemd/system/rv-telemetry.service`, set LAN firewall policy, then start `sudo systemctl start rv-telemetry`.
5. Confirm `http://rv-hub.local:8787/api/health` works while Internet is disconnected before connecting a tablet.

The systemd service runs as the non-login `rvtelemetry` user, persists state in `/var/lib/rv-telemetry`, disables the simulator, and restarts after a recoverable failure. It expects a protected 5 V / 5 A Pi supply with controlled shutdown hardware; the service cannot make an unsafe power source safe.

## Verification

```bash
npm test
npm run typecheck
npm run build
```

The intended bench gate is a 15-minute simulated drive with persistent history, dashboard alerts, a correct runtime session, a controlled hub restart, and a valid CSV export.
