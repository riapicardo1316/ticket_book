# Landing Page Deployment Design

**Date:** 2026-03-07
**Goal:** Serve landing page at `getsynth.io` and onboarding app at `getsynth.io/synthclaw`

## Current State

- Caddy serves onboarding app (`onboarding/dist`) at root `getsynth.io`
- API reverse-proxied at `getsynth.io/api/*` and `api.getsynth.io`
- Gateway runs as systemd service on port 4000
- `landing-page/` exists in repo but is not deployed to EC2

## Approach

Two separate Vite builds, Caddy routes by path. Landing page at root, onboarding under `/synthclaw/`.

## Code Changes

### 1. Onboarding `vite.config.ts` — add base path

```ts
export default defineConfig({
  base: '/synthclaw/',
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
```

### 2. Onboarding `App.tsx` — add basename to router

```tsx
<BrowserRouter basename="/synthclaw">
```

Internal navigations (`navigate('/')`) resolve to `/synthclaw/` automatically. OAuth callback route `/callback` becomes `/synthclaw/callback` in the browser.

### 3. Gateway `config.ts` — configurable base path

Add `FRONTEND_BASE_PATH` env var. Use it when constructing the OAuth redirect URI:

```ts
export const FRONTEND_BASE_PATH = process.env.FRONTEND_BASE_PATH || '';
```

Update OAuth redirect URI construction to: `${FRONTEND_ORIGIN}${FRONTEND_BASE_PATH}/callback`

### 4. Landing page Navbar — link to onboarding

Update the LOGIN button in `landing-page/src/components/Navbar.tsx` to link to `/synthclaw`.

### 5. Caddy config

```
getsynth.io {
    handle /api/* {
        reverse_proxy localhost:4000
    }

    handle /synthclaw/* {
        root * /home/ec2-user/nanoclaw/onboarding/dist
        uri strip_prefix /synthclaw
        try_files {path} /index.html
        file_server
    }

    handle {
        root * /home/ec2-user/nanoclaw/landing-page/dist
        try_files {path} /index.html
        file_server
    }
}

api.getsynth.io {
    reverse_proxy localhost:4000
}
```

## Deployment Steps

1. Pull latest code on EC2
2. `cd landing-page && npm install && npm run build`
3. `cd ../onboarding && npm install && npm run build`
4. Add `FRONTEND_BASE_PATH=/synthclaw` to `gateway/.env`
5. `sudo systemctl restart nanoclaw-gateway`
6. Update `/etc/caddy/Caddyfile` with new config
7. `sudo systemctl reload caddy`
8. Update Google OAuth redirect URI in Google Cloud Console: `https://getsynth.io/callback` -> `https://getsynth.io/synthclaw/callback`

## Rollback

Revert Caddyfile to serve onboarding at root, reload Caddy. Immediate recovery.
