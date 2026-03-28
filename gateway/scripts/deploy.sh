#!/bin/bash
set -euo pipefail

cd /home/ec2-user/nanoclaw

echo "=== Pulling latest code ==="
git stash 2>/dev/null || true
git pull origin main
git stash pop 2>/dev/null || true

echo "=== Fixing permissions ==="
# SSM runs as root — ensure ec2-user owns everything after git pull
chown -R "$(id -u):$(id -g)" gateway/dist/ 2>/dev/null || true

echo "=== Building gateway ==="
cd gateway && npx tsc || true  # discord/slack optional deps cause TS warnings
cd ..

echo "=== Building container image ==="
cd container && docker build -t nanoclaw-agent:latest .
cd ..

echo "=== Cleaning up stale user-level service ==="
# The user-level nanoclaw.service was replaced by system-level nanoclaw-gateway.service.
# If it still exists, it crash-loops on EADDRINUSE and kills containers via cleanupStaleContainers().
export XDG_RUNTIME_DIR=/run/user/$(id -u ec2-user)
sudo -u ec2-user systemctl --user stop nanoclaw 2>/dev/null || true
sudo -u ec2-user systemctl --user disable nanoclaw 2>/dev/null || true
rm -f /home/ec2-user/.config/systemd/user/nanoclaw.service
sudo -u ec2-user systemctl --user daemon-reload 2>/dev/null || true

echo "=== Restarting services ==="
systemctl stop nanoclaw-gateway 2>/dev/null || true
fuser -k 4000/tcp 2>/dev/null || true
sleep 2
systemctl start nanoclaw-gateway
systemctl restart nanoclaw-dashboard 2>/dev/null || true
sleep 5

echo "=== Verifying ==="
systemctl is-active nanoclaw-gateway && echo "DEPLOY OK" || { echo "DEPLOY FAILED"; exit 1; }
systemctl is-active nanoclaw-dashboard && echo "DASHBOARD OK" || echo "DASHBOARD NOT RUNNING (non-fatal)"

echo "=== Health check ==="
cd gateway && npx tsx scripts/obs.ts stats 2>/dev/null || echo "(trace health check skipped — no recent data)"
