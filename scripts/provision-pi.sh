#!/usr/bin/env bash
set -euo pipefail

# Run on a fresh Raspberry Pi OS Lite 64-bit image after copying this repository
# to /opt/rv-telemetry. It intentionally does not flash media or modify firewall
# rules: network policy depends on the RV's final Starlink LAN configuration.

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run with sudo on the Pi: sudo ./scripts/provision-pi.sh"
  exit 1
fi

APP_ROOT=/opt/rv-telemetry
DATA_ROOT=/var/lib/rv-telemetry

apt-get update
apt-get install --yes --no-install-recommends build-essential ca-certificates sqlite3

if ! id -u rvtelemetry >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/rvtelemetry --shell /usr/sbin/nologin rvtelemetry
fi

install -d -o rvtelemetry -g rvtelemetry -m 0750 "$DATA_ROOT" "$DATA_ROOT/backups"
chown -R rvtelemetry:rvtelemetry "$APP_ROOT"

cd "$APP_ROOT"
sudo -u rvtelemetry npm ci
sudo -u rvtelemetry npm run build
sudo -u rvtelemetry npm prune --omit=dev

install -m 0644 deploy/rv-telemetry.service /etc/systemd/system/rv-telemetry.service
systemctl daemon-reload
systemctl enable rv-telemetry.service
echo "Provisioning complete. Start after validating /etc/rv-telemetry and network policy: sudo systemctl start rv-telemetry"
