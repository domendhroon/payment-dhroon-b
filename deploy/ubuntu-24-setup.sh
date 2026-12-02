#!/usr/bin/env bash
set -euo pipefail

# Hostinger VPS Ubuntu 24.04 Deployment Bootstrap
# Run as root or sudo user

apt-get update -y
apt-get install -y ca-certificates curl gnupg ufw certbot

# Install Docker Engine + Compose plugin
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

# Configure Firewall (SSH, HTTP, HTTPS only)
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "1. Point DNS A record for payment.dhroon.xyz to this VPS IP."
echo "2. Copy .env.example to .env and set APP_URL=https://payment.dhroon.xyz, ALLOWED_ORIGINS=https://payment.dhroon.xyz, JWT_SECRET, ENCRYPTION_MASTER_KEY, ADMIN_BOOTSTRAP_PASSCODE."
echo "3. Start API on 127.0.0.1:3005: docker compose up -d --build"
echo "4. If VPS already runs Nginx on 80/443: copy deploy/nginx-host-payment.dhroon.xyz.conf to /etc/nginx/sites-available/payment.dhroon.xyz, enable it, reload nginx, and run: certbot --nginx -d payment.dhroon.xyz"
echo "   (Or on a clean VPS without 80/443 in use: certbot certonly --standalone -d payment.dhroon.xyz && docker compose --profile bundled-nginx up -d)"
