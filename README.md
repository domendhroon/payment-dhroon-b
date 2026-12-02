# Dhroon PayLedger

Independent multi-tenant payment management and verification platform with an Android SMS gateway (HMAC-SHA256), external merchant API, manual/automatic reconciliation, and signed webhooks (`https://payment.dhroon.xyz`).

## Stack

- **Backend**: Node.js 22, TypeScript, Express, SQLite (`better-sqlite3`, persisted in `data/payledger.db`), Zod
- **Frontend**: React 19, Vite 8, Tailwind CSS v4
- **Testing**: Vitest + Supertest

## Quick Local Setup

```bash
npm install
cp .env.example .env
npm run dev
```

App runs on `http://localhost:3000`. Run automated tests with:

```bash
npm test
```

## Production VPS Deployment (`https://payment.dhroon.xyz`)

### 1. Configure Environment

Create `.env` from `.env.example` (never commit `.env` to GitHub):

```env
NODE_ENV=production
PORT=3000
APP_URL=https://payment.dhroon.xyz
ALLOWED_ORIGINS=https://payment.dhroon.xyz
SQLITE_PATH=/app/data/payledger.db

# Generate 64-char hex secrets (e.g. openssl rand -hex 32)
JWT_SECRET=
ENCRYPTION_MASTER_KEY=
ADMIN_BOOTSTRAP_PASSCODE=
```

### 2. Start Docker Container (Port `3005` on Localhost)

Designed for VPS servers where ports `80/443` are already used by existing websites:

```bash
docker compose up -d --build
```

PayLedger listens on `127.0.0.1:3005` (mapped to container port `3000`) with persistent SQLite storage in the `app_data` volume (`/app/data/payledger.db`).

### 3. Host Nginx Reverse Proxy + SSL

```bash
sudo cp deploy/nginx-host-payment.dhroon.xyz.conf /etc/nginx/sites-available/payment.dhroon.xyz
sudo ln -s /etc/nginx/sites-available/payment.dhroon.xyz /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d payment.dhroon.xyz
```

> If your VPS does **not** have another web server on ports `80/443`, you can run the bundled Nginx container with `docker compose --profile bundled-nginx up -d` after issuing certificates.

## Documentation

- [Website Integration Guide](./docs/WEBSITE_SETUP_GUIDE.md)
- [External API & Webhook Verification](./docs/EXTERNAL_API_INTEGRATION_GUIDE.md)
- [Android Device Pairing & SMS Gateway](./docs/ANDROID_PAIRING_GUIDE.md)
- [Architecture & API Reference](./docs/ARCHITECTURE_AND_API.md)
