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
echo "2. Issue SSL cert: certbot certonly --standalone -d payment.dhroon.xyz"
echo "3. Ensure .env sets APP_URL=https://payment.dhroon.xyz, ALLOWED_ORIGINS=https://payment.dhroon.xyz, JWT_SECRET, ENCRYPTION_MASTER_KEY, POSTGRES_PASSWORD."
echo "4. Start services with: docker compose up -d --build"
