# NanoClaw Operations Reference

Quick-reference for operating the production instance via AWS SSM. All commands are copy-paste-ready.

## SSM Base Pattern

```bash
# Send command
aws ssm send-command \
  --instance-ids i-060de0f51e4e2f937 \
  --region us-east-1 \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["export HOME=/home/ec2-user && COMMAND_HERE"]' \
  --query 'Command.CommandId' --output text

# Get output (wait 3-5s after send)
aws ssm get-command-invocation \
  --command-id "CMD_ID" \
  --instance-id i-060de0f51e4e2f937 \
  --region us-east-1 \
  --query '[Status, StandardOutputContent, StandardErrorContent]' --output text
```

## User Lookup Commands

All queries use: `sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db`

Replace `SQLITE_QUERY` in the SSM pattern above with these:

```bash
# 1. List all users
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT id, email, telegram_user_id, status FROM users;"

# 2. Find user by email
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT * FROM users WHERE email = 'USER@EMAIL.COM';"

# 3. Find user by Telegram ID
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT * FROM users WHERE telegram_user_id = 'TELEGRAM_ID';"

# 4. Find user by channel
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT u.id, u.email, uc.channel_type, uc.channel_user_id FROM users u JOIN user_channels uc ON u.id = uc.user_id WHERE uc.channel_user_id = 'CHANNEL_USER_ID';"

# 5. Get user's scheduled tasks
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT id, prompt, schedule_type, schedule_value, status, next_run FROM scheduled_tasks WHERE user_id = 'USER_ID';"

# 6. Get user's linked channels
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT channel_type, channel_user_id, linked_at FROM user_channels WHERE user_id = 'USER_ID';"

# 7. Get user usage/cost today
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT user_id, model, SUM(tokens_in) as total_in, SUM(tokens_out) as total_out, SUM(cost_usd) as total_cost FROM usage_tracking WHERE date(timestamp) = date('now') AND user_id = 'USER_ID' GROUP BY model;"
```

## Service Ops

```bash
# Check status
systemctl is-active nanoclaw-gateway

# Restart service
sudo systemctl restart nanoclaw-gateway

# Tail logs (last 50 lines)
tail -50 /home/ec2-user/nanoclaw/logs/gateway.log
```

## Deploy

```bash
aws ssm send-command \
  --instance-ids i-060de0f51e4e2f937 \
  --region us-east-1 \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["export HOME=/home/ec2-user && git config --global --add safe.directory /home/ec2-user/nanoclaw && cd /home/ec2-user/nanoclaw && bash gateway/scripts/deploy.sh"]' \
  --timeout-seconds 300 \
  --query 'Command.CommandId' --output text
```

## DB Schema Quick-Ref

| Table | Key Columns |
|-------|-------------|
| `users` | id, email, telegram_user_id, messenger, status, suspended_at, suspended_reason, google_access_token, google_refresh_token, container_id, container_port, created_at, updated_at |
| `user_channels` | user_id, channel_type, channel_user_id, linked_at (PK: user_id+channel_type) |
| `scheduled_tasks` | id, user_id, prompt, schedule_type, schedule_value, context_mode, next_run, last_run, last_result, status, created_at |
| `usage_tracking` | id, user_id, session_id, timestamp, tokens_in, tokens_out, model, cost_usd |
| `link_tokens` | token, user_id, expires_at, used |
| `auto_reply_rules` | id, user_id, pattern, response, enabled, created_at |
| `task_run_logs` | id, task_id, run_at, duration_ms, status, result, error |

## Access Gate — Debugging User Suspension

All access-gate activity uses consistent log prefixes for easy grep. See full spec: `docs/superpowers/specs/2026-03-19-access-gate-design.md`

### Log Prefixes

| Prefix | Meaning |
|--------|---------|
| `[access-gate]` | Suspension blocks, state changes (suspend/activate) |
| `[admin-direct]` | Direct messages from admin to user (no agent involved) |

### Grep Patterns (run via SSM against gateway.log)

```bash
# All suspension activity
grep "access-gate" /home/ec2-user/nanoclaw/logs/gateway.log

# Blocked messages only (user tried to talk while suspended)
grep "access-gate.*BLOCKED" /home/ec2-user/nanoclaw/logs/gateway.log

# Suspension state changes (who was suspended/activated and when)
grep -E "access-gate.*(SUSPENDED|ACTIVATED)" /home/ec2-user/nanoclaw/logs/gateway.log

# Direct messages from admin
grep "admin-direct" /home/ec2-user/nanoclaw/logs/gateway.log

# Activity for a specific user (replace abc12345 with 8-char user ID prefix)
grep "abc12345" /home/ec2-user/nanoclaw/logs/gateway.log | grep -E "access-gate|admin-direct"

# Skipped scheduled tasks for suspended users
grep "access-gate.*SKIPPED" /home/ec2-user/nanoclaw/logs/gateway.log
```

### DB Queries

```bash
# List all suspended users
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT id, email, suspended_at, suspended_reason FROM users WHERE suspended_at IS NOT NULL;"

# Check if a specific user is suspended
sqlite3 -header -column /home/ec2-user/nanoclaw/gateway/data/gateway.db "SELECT email, status, suspended_at, suspended_reason FROM users WHERE email = 'USER@EMAIL.COM';"
```

### Key Files

| File | What it does |
|------|-------------|
| `gateway/src/access-gate.ts` | `checkAccessGate()` helper — single source of truth for suspension checks |
| `gateway/src/db.ts` | `suspendUser()`, `activateUser()`, `getSuspensionMessage()` |
| `gateway/src/admin.ts` | `PATCH /api/admin/users/:id/status`, `POST /api/admin/direct-message` |
| `gateway/src/bot.ts` | Telegram entry-point gate checks |
| `gateway/src/index.ts` | Channel manager + legacy path gate checks |
| `gateway/src/task-scheduler.ts` | Scheduled task skip for suspended users (before dispatch) |

## Gotchas

- **SSM runs as root** — always prefix with `export HOME=/home/ec2-user`
- **No parentheses** in SSM command strings (shell breaks on them)
- **Min timeout** is 30 seconds — don't set `--timeout-seconds` below 30
- **Deploy via `deploy.sh` only** — never scp/rsync/ssh; push to `main` first, then run deploy command above
- **Never SSH** — there is no SSH access; all access is via SSM
