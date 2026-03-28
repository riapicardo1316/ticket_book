# Onboarding Frontend Redesign — Synth Claw

**Date:** 2026-03-04
**Scope:** `onboarding/` frontend only — no backend, no gateway, no container changes
**Reference:** https://parallel.ai/ aesthetic

---

## Goal

Replace the dark/cyberpunk look (Orbitron font, cyan glow, deep black) with a clean, minimal white-background design inspired by parallel.ai. All infrastructure, API contracts, WebSocket logic, and state management remain untouched.

---

## Branding

- Product name: **Synth Claw**
- Logo wordmark: `synth claw` — lowercase, 600 weight, Geist font
- Remove all "NanoClaw", "Claw", and unrelated branding from visible UI text

---

## Design System

### Colors

| Token | Value | Usage |
|-------|-------|-------|
| `--bg` | `#FFFFFF` | Page background |
| `--surface` | `#F5F5F5` | Cards, inputs |
| `--surface-hover` | `#EBEBEB` | Hover states |
| `--text-primary` | `#0A0A0A` | Headings, body |
| `--text-secondary` | `#737373` | Hints, labels |
| `--accent` | `#E85D04` | Primary CTAs, active steps, highlights |
| `--accent-dim` | `rgba(232, 93, 4, 0.08)` | Selected card bg |
| `--border` | `#E5E5E5` | Default borders |
| `--border-strong` | `#D4D4D4` | Focused/hover |
| `--success` | `#16A34A` | Completion |
| `--error` | `#DC2626` | Errors |

### Typography

- **Font:** Geist (load via `https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap`)
- **Monospace:** Geist Mono for technical text (step numbers, member counts, status lines)
- Remove: Orbitron, IBM Plex Sans
- Heading: 600–700 weight, 28–32px
- Body: 400 weight, 15px
- Labels: 11–12px uppercase, `letter-spacing: 0.08em`

---

## Layout

- Max-width content container: `480px`, centered
- Fixed header with `1px solid var(--border)` bottom border
- Full-height screen wrapper, vertically centered content
- Single screen per step (no scroll within a step)

---

## Components

### Header
- Left: `synth claw` wordmark (lowercase, 600 weight, 18px)
- Right: `01 / 04` step counter in Geist Mono, `--text-secondary`
- No background fill, just border-bottom

### StepIndicator
- Horizontal row: `01 → 02 → 03 → 04`
- Completed: `#E85D04` color + `✓` prefix
- Active: `#0A0A0A` bold
- Pending: `#D4D4D4`
- 12px Geist Mono
- Label beneath each: `ACCOUNT`, `MESSENGER`, `CONNECT`, `DONE` (11px uppercase)

### Buttons
- **Primary black:** `bg: #0A0A0A`, white text, uppercase, `letter-spacing: 0.08em`, `border-radius: 2px`, full-width
- **Primary orange:** `bg: #E85D04`, white text — completion CTA only
- **Outline:** white bg, `1px solid #0A0A0A`, black text — secondary actions
- No border-radius beyond 2px (sharp, like parallel.ai)

### Cards (MessengerCard, GroupCard)
- White bg, `1px solid var(--border)`, `4px` radius
- Hover: border → `#0A0A0A`
- Selected: `--accent-dim` bg, `1px solid #E85D04`, small orange dot top-right corner

### ErrorBanner
- `bg: #FEF2F2`, `1px solid #FECACA`, `#DC2626` text
- Dismissible with `×`

---

## Screens

### Step 01 — GoogleSignIn
- Heading: `"Sign in to get started"`
- Subtext: `"We'll use your Google account to create your Synth Claw session."`
- Button: full-width black `"SIGN IN WITH GOOGLE"` with inline Google G icon
- Already connected state: orange `✓` + `"Connected as user@email.com"` + black `"CONTINUE →"`

### Step 02 — PickMessenger
- Heading: `"Choose your messenger"`
- Two cards side by side (WhatsApp, Telegram)
- Each: icon, bold name, one-line gray description
- Full-width black `"CONTINUE →"` (disabled until selection)

### Step 03 — ConnectWhatsApp
- Heading: `"Connect WhatsApp"`
- QR code in clean white card, thin border, no glow
- Status: `"Waiting for scan..."` in gray Geist Mono, subtle pulse animation

### Step 03 — ConnectTelegram
- Heading: `"Connect Telegram"`
- Orange button: `"OPEN SYNTH CLAW ON TELEGRAM →"`
- Status line below updates to `"Linked ✓"` on WebSocket success

### Step 03b — PickGroup (WhatsApp only)
- Heading: `"Select a group"`
- Full-width search input, Geist, placeholder `"Search groups..."`
- GroupCards stacked: bold name + gray Geist Mono member count
- Black `"CONFIRM GROUP →"` at bottom

### Step 04 — Complete
- Centered: large orange `✓`, heading `"You're all set."`
- Subtext: `"Synth Claw is ready on [Messenger]"`
- Orange `"OPEN SYNTH CLAW →"` CTA
- Small gray text link: `"Reset & logout"` — no button treatment

---

## What Does NOT Change

- All API calls, endpoints, headers
- WebSocket logic (QR stream, Telegram status)
- `useOnboarding.ts` hook — state, flow, transitions
- OAuth callback logic and sessionStorage handling
- `vite.config.ts` proxy configuration
- Component file names and prop interfaces
- All conditional routing (Telegram skips PickGroup, etc.)
