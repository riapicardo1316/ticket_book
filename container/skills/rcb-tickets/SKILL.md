---
name: rcb-tickets
description: RCB IPL ticket monitor and auto-booker for shop.royalchallengers.com. Handles proactive monitoring, phone+OTP login, virtual queue waiting, automatic seat selection (maximum seats), and payment handoff. Use when user asks about RCB tickets, IPL tickets, checking availability, booking seats, or setting up ticket monitoring.
allowed-tools: Bash(agent-browser:*), send_message, schedule_task
---

# RCB Autonomous Ticket Booker

Fully autonomous. Monitors → logs in → joins queue → books MAXIMUM seats → hands off at payment.
NO screenshots ever. Text status updates only.

## Key Facts

- Login page: `https://shop.royalchallengers.com/auth`
- Tickets page: `https://shop.royalchallengers.com/tickets`
- Login: 10-digit mobile → 5-digit OTP
- Auth cookie: `rtokn`
- Prefs file: `/workspace/group/rcb-prefs.json`
- Session file: `/workspace/group/rcb-session.json`

---

## SETUP — First Time Only

```bash
cat /workspace/group/rcb-prefs.json 2>/dev/null || echo "NO_PREFS"
```

If NO_PREFS, ask ONE question at a time:

1. *"What's your 10-digit mobile number registered with RCB?"*
2. *"Which ticket category — Silver, Gold, Platinum, or any (cheapest available)?"*

Do NOT ask for quantity — always select MAXIMUM (4 seats). Save to prefs:

```bash
cat > /workspace/group/rcb-prefs.json << 'EOF'
{
  "mobile": "<10_digit_number>",
  "category": "<Silver|Gold|Platinum|any>",
  "quantity": 4,
  "watchMatches": ["all"],
  "autoBook": true,
  "setupComplete": true
}
EOF
```

Tell user:
> *✅ Setup complete! Monitoring every 30 minutes. When tickets go live I'll join the queue, grab 4 seats, and only ping you when it's time to pay.*

Then schedule monitoring + run LOGIN flow immediately.

---

## MONITORING — Proactive Check

Check session first:

```bash
cat /workspace/group/rcb-session.json 2>/dev/null || echo "NO_SESSION"
```

If no session → run LOGIN flow, then check tickets.

Check availability with screenshot proof:

```bash
agent-browser open https://shop.royalchallengers.com/tickets
agent-browser wait --load networkidle
agent-browser wait 3000
agent-browser screenshot /workspace/group/rcb-check.png
agent-browser get text body
```

ALWAYS send the screenshot to the user so they can see what the browser found:
```
send_message({ text: "🔍 Checked at [time]:", file_path: "/workspace/group/rcb-check.png", file_type: "photo" })
```

Parse text for:
- "Book Now" / "Buy" → tickets AVAILABLE → immediately go to QUEUE + BOOKING
- "Sold Out" / "Coming Soon" → not available → send screenshot + text status

**If tickets found**, send:
> *🚨 RCB tickets are LIVE! Joining the queue for [match]. Stand by — handling everything now.*

**If sold out / not available**, send:
> *Still sold out / not available as of [time].* (+ screenshot already sent above)

---

## LOGIN — Phone + OTP

### Step 1 — Open login

```bash
agent-browser open https://shop.royalchallengers.com/auth
agent-browser wait --load networkidle
agent-browser snapshot -i
```

### Step 2 — Enter mobile

```bash
cat /workspace/group/rcb-prefs.json
agent-browser find placeholder "Mobile No." fill "<mobile_from_prefs>"
agent-browser find text "LOGIN" click
agent-browser wait 3000
agent-browser snapshot -i
```

### Step 3 — Ask for OTP

Send: *"📱 OTP sent to your number. Reply with the 5-digit OTP immediately — expires in 2 minutes!"*

### Step 4 — Enter OTP

```bash
agent-browser find label "Enter OTP." fill "<otp_from_user>"
agent-browser find text "LOGIN" click
agent-browser wait --load networkidle
```

### Step 5 — Save session

```bash
agent-browser eval "JSON.stringify({ rtokn: document.cookie.match(/rtokn=([^;]+)/)?.[1], mobtokn: document.cookie.match(/mobtokn=([^;]+)/)?.[1] })"
```

```bash
cat > /workspace/group/rcb-session.json << 'EOF'
{
  "rtokn": "<rtokn_value>",
  "mobtokn": "<mobtokn_value>",
  "mobile": "<mobile_number>",
  "savedAt": "<iso_timestamp>"
}
EOF
```

Send: *"✅ Logged in! Monitoring is active."*

---

## QUEUE — Auto Wait

When tickets are live:

```bash
agent-browser open https://shop.royalchallengers.com/tickets
agent-browser wait --load networkidle
agent-browser eval "JSON.stringify({ inQueue: !!document.querySelector('[class*=queue],[id*=queue],[class*=wait]'), position: window.__queueit?.position, total: window.__queueit?.total, waitMins: window.__queueit?.waitTime })"
agent-browser get text body
```

Poll every 2 minutes. Send update every 5 position changes:
> *⏳ Queue: Position #[X] of ~[total] people waiting. Est. wait: [N] min. Holding your spot...*

When queue clears:
> *✅ Through the queue! Grabbing seats now...*

---

## BOOKING — Maximum Seats

### Step 1 — Select match

```bash
agent-browser snapshot -i
```

Click preferred match from prefs, or first available:

```bash
agent-browser find text "<match_name>" click
agent-browser wait --load networkidle
```

### Step 2 — Select category

```bash
agent-browser snapshot -i
```

Pick preferred category or cheapest available:

```bash
agent-browser find text "<category>" click
agent-browser wait 1000
```

### Step 3 — Set quantity to MAXIMUM (4)

```bash
agent-browser snapshot -i
```

```bash
# Try spinbutton input first
agent-browser find role "spinbutton" fill "4"
# OR click + button 3 times from default of 1
```

If 4 not allowed, try 3, then 2. Always grab the maximum allowed.

Send: *"🎟️ Selected: [category] × [qty] seats = ₹[total]. Going to checkout..."*

### Step 4 — Proceed

```bash
agent-browser find text "Add to Cart" click
agent-browser wait --load networkidle
```

If attendee name form appears:
Send: *"Need your full name for the tickets — reply now!"*
Wait for reply, fill in.

---

## PAYMENT HANDOFF

When payment page loads:

```bash
agent-browser get text body
agent-browser get url
```

Send:
> *🏏 TICKETS READY FOR PAYMENT!*
>
> *Match:* [match] — [date]
> *Seats:* [category] × [qty]
> *Total:* ₹[amount]
>
> *💳 Payment page is open.*
> Reply with your *UPI ID* and I'll complete it — or reply *'link'* for the URL to pay yourself.
> ⚡ ~10 minutes before timeout!

**If UPI ID received:**

```bash
agent-browser snapshot -i
agent-browser find placeholder "UPI" fill "<upi_id>"
agent-browser find text "Pay" click
agent-browser wait --load networkidle
agent-browser get text body
```

If confirmed: *"🎉 BOOKED! RCB tickets confirmed! Check your phone for confirmation. Enjoy the match! 🔴⚫"*

**If 'link' received:**

```bash
agent-browser get url
```

> *👉 Pay here: [url]*

---

## SCHEDULER SETUP

Use `schedule_task`:
- Type: `cron`
- Expression: `*/30 8-23 * * *`
- Context: `isolated`
- Prompt: `Check RCB ticket availability. Read /home/node/.claude/skills/rcb-tickets/SKILL.md and follow MONITORING section.`

---

## ERROR HANDLING

| Situation | Action |
|---|---|
| OTP wrong | Ask again, max 3 tries |
| Queue > 45 min | Update every 10 min |
| Session expired | Re-login silently |
| Category sold out | Pick next cheapest, notify |
| Can't set qty to 4 | Try 3, then 2 |
| Cloudflare challenge visible | Wait 8s, reload, retry |
| Payment timeout | Get URL, send link immediately |

---

## RULES

- Mobile: 10 digits, no +91
- OTP: 5 digits, 2 min expiry — user must reply IMMEDIATELY
- ALWAYS select maximum seats (try 4, minimum 2)
- NEVER send screenshots — text updates only
- NEVER ask about quantity — always try maximum
- Save confirmation to `/workspace/group/rcb-confirmation.txt`
