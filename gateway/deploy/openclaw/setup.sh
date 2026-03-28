#!/bin/bash
# Setup OpenClaw Gateway for SafeSurf on EC2
# Run this via SSM on i-060de0f51e4e2f937
set -euo pipefail

echo "=== Installing OpenClaw ==="
npm install -g openclaw@latest

echo "=== Creating workspace ==="
mkdir -p /home/ec2-user/.openclaw/workspace/observability

echo "=== Copying CLAUDE.md ==="
cp /home/ec2-user/nanoclaw/gateway/deploy/openclaw/CLAUDE.md /home/ec2-user/.openclaw/workspace/CLAUDE.md

echo "=== Copying config ==="
cp /home/ec2-user/nanoclaw/gateway/deploy/openclaw/config.yaml /home/ec2-user/.openclaw/config.yaml

echo "=== Symlinking observability data ==="
# Remove existing symlink/dir if present, then create symlink
rm -rf /home/ec2-user/.openclaw/workspace/observability
ln -sf /home/ec2-user/nanoclaw/gateway/data/observability /home/ec2-user/.openclaw/workspace/observability

echo "=== Installing systemd service ==="
sudo cp /home/ec2-user/nanoclaw/gateway/deploy/openclaw/openclaw-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable openclaw-gateway
sudo systemctl start openclaw-gateway

echo "=== Verifying ==="
sleep 2
systemctl is-active openclaw-gateway && echo "OpenClaw Gateway: RUNNING" || echo "OpenClaw Gateway: FAILED"
echo ""
echo "Setup complete. SafeSurf now uses OpenClaw Gateway on ws://127.0.0.1:18789"
