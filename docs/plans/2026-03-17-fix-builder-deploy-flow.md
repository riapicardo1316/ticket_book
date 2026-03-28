# Fix Builder Deploy Flow — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Fix the agent flow so it can deploy existing HTML dashboards through the builder sandbox without getting stuck after `create_project`.

**Architecture:** Three coordinated instruction changes — CLAUDE.md gets a deploy workflow section, MCP tool descriptions get prompt composition guidance, and pm-pipeline SKILL.md gets a fast-track path for existing work.

**Tech Stack:** Markdown (CLAUDE.md, SKILL.md), TypeScript (ipc-mcp-stdio.ts)

---

## Context

The agent has an HTML dashboard file (`agentq-dashboard.html`) in its workspace. When the user says "deploy it", the agent:
1. Calls `create_project` (sandbox spins up OK)
2. Gets stuck — doesn't know what to pass to `build_project`
3. Retries `create_project` in a loop

Three instruction gaps cause this:
- CLAUDE.md has no deploy workflow (only triggers on "build/design/create")
- `build_project` tool description doesn't explain how to compose prompts from existing files
- pm-pipeline SKILL.md actively blocks `build_project` without `technical-spec.md`

---

### Task 1: Add Deploy Workflow to CLAUDE.md

**Files:**
- Modify: `groups/global/CLAUDE.md:72-108`

**What to change:**

Replace the "Dashboard Builder" tool list (lines 72-79) with an expanded version that includes workflow guidance, and add a new "Deploying Existing Work" section after the MANDATORY Pipeline section (after line 107).

**Step 1: Expand the Dashboard Builder tool descriptions in CLAUDE.md**

Replace lines 72-79:
```
*Dashboard Builder:*
• `create_project` — Spin up a builder sandbox for a dashboard project
• `build_project` — Send a technical spec to the builder sandbox to compile into a working dashboard
• `preview_project` — Take a screenshot of the running dashboard and return it
• `deploy_project` — Deploy a built dashboard to a live public URL (max 3 per user)
• `wake_project` — Wake a sleeping deployed dashboard (~5 seconds)
• `undeploy_project` — Take a deployed dashboard offline permanently
• `stop_project` — Tear down the builder sandbox (not the deployed version)
```

With:
```
*Dashboard Builder:*
• `create_project` — Spin up a builder sandbox (Next.js + Tailwind). Always call this first.
• `build_project` — Send a prompt to Claude Code in the sandbox. The prompt should contain EITHER a full technical spec OR the complete content of an existing HTML/code file with instructions to adapt it into the Next.js project. Read your file with the Read tool first, then paste its full content into the prompt.
• `preview_project` — Screenshot the running dashboard. Send it to the user via `send_message` with `file_type: "photo"`.
• `deploy_project` — Deploy to a live URL (max 3 per user). Requires a successful `build_project` first.
• `wake_project` — Wake a sleeping deployed dashboard (~5 seconds)
• `undeploy_project` — Take a deployed dashboard offline permanently
• `stop_project` — Tear down the builder sandbox (not the deployed version)

*Dashboard Builder workflow:* `create_project` → `build_project(prompt)` → `preview_project` → (user approves) → `deploy_project` → `stop_project`. Always follow this sequence. Never skip `build_project`.
```

**Step 2: Add "Deploying Existing Work" section after the MANDATORY Pipeline section**

After line 107 (end of "How to activate" section), add:
```
## Deploying Existing Dashboards or HTML Files

When the user asks to *deploy* an existing dashboard, HTML file, or code they already have (NOT create a new one from scratch), do NOT use the pm-pipeline. Instead, follow this direct workflow:

1. Find the file in your workspace (e.g. `/workspace/group/dashboard.html`)
2. Read the file content using the Read tool
3. `create_project` — spin up the sandbox
4. `build_project` — pass the FULL file content as the prompt:
   ```
   build_project({
     project_name: "{name}",
     prompt: "Convert the following HTML dashboard into a Next.js + Tailwind project. Keep all the visual design, layout, colors, and functionality exactly as-is. Make it responsive. Here is the complete HTML:\n\n{paste full HTML content here}"
   })
   ```
5. `preview_project` — take a screenshot, send to user
6. Wait for user approval, then `deploy_project`
7. `stop_project` — free the builder sandbox

*Trigger phrases:* "deploy it", "deploy my dashboard", "put it live", "make it accessible", "host it", "give me a link", or when user references an existing file they want deployed.

*Key rule:* The `build_project` prompt MUST contain the actual file content — not just a file path. The builder sandbox is a separate container and cannot access your workspace files.
```

**Step 3: Verify the edit**

Run: Read the modified file and confirm both sections are present.

**Step 4: Commit**

```bash
git add groups/global/CLAUDE.md
git commit -m "feat: add deploy workflow for existing dashboards to agent instructions"
```

---

### Task 2: Improve MCP Tool Descriptions

**Files:**
- Modify: `container/agent-runner/src/ipc-mcp-stdio.ts:414-448`

**What to change:**

Improve the `create_project` and `build_project` tool descriptions to make the workflow sequence explicit and explain how to compose the prompt.

**Step 1: Update create_project description**

Replace (line 415-416):
```typescript
  `Create a new builder sandbox project. Spins up a Docker container with Next.js + Tailwind pre-installed.
Returns the project name and preview port. Use this before build_project.`,
```

With:
```typescript
  `Create a new builder sandbox project. Spins up a Docker container with Next.js + Tailwind pre-installed.
Returns the project name and preview port.
IMPORTANT: After create_project succeeds, you MUST call build_project next with a detailed prompt. Never stop after just creating — the sandbox is empty until you build.`,
```

**Step 2: Update build_project description**

Replace (line 444-445):
```typescript
  `Send a build prompt to Claude Code running inside the builder sandbox. Claude Code will modify the project files based on your prompt.
The project must be created first with create_project. Builds can take several minutes.`,
```

With:
```typescript
  `Send a build prompt to Claude Code running inside the builder sandbox. Claude Code will modify the project files based on your prompt.
The project must be created first with create_project. Builds can take several minutes.

The prompt parameter should contain ONE of:
1. A complete technical spec (from the pm-pipeline design process)
2. The FULL content of an existing HTML/code file with instructions to adapt it into the Next.js project (read the file first, paste content into prompt)
3. A detailed description of what to build from scratch

IMPORTANT: The builder sandbox cannot access your workspace files. You must paste file CONTENT into the prompt, not file paths.`,
```

**Step 3: Update build_project prompt parameter description**

Replace (line 448):
```typescript
    prompt: z.string().describe('Detailed instructions for what to build or change. Be specific about UI, layout, colors, content.'),
```

With:
```typescript
    prompt: z.string().describe('The build instructions. For new dashboards: paste the full technical spec. For existing HTML files: read the file, then paste the COMPLETE file content with instructions like "Convert this HTML into a Next.js + Tailwind project, keeping the same visual design." For changes: describe what to change (the builder remembers prior builds).'),
```

**Step 4: Build the agent-runner to verify TypeScript compiles**

Run: `cd container/agent-runner && npm run build`
Expected: No errors

**Step 5: Commit**

```bash
git add container/agent-runner/src/ipc-mcp-stdio.ts
git commit -m "feat: improve builder MCP tool descriptions with prompt composition guidance"
```

---

### Task 3: Add Fast-Track Path to pm-pipeline SKILL.md

**Files:**
- Modify: `container/skills/pm-pipeline/SKILL.md`

**What to change:**

Add an "Existing Work Fast-Track" section near the top of the skill (after the pipeline overview but before Step 1) so the agent knows to bypass the full pipeline when deploying existing work.

**Step 1: Add fast-track section after the pipeline overview**

Find the line that starts the State Machine section (`## State Machine`). Insert before it:

```markdown
## Existing Work Fast-Track

If the user already has a completed HTML dashboard, webpage, or code file and just wants to deploy it, do NOT run the full pipeline. Instead:

1. Read the existing file from the workspace
2. Call `create_project` with a descriptive name
3. Call `build_project` with the full file content as the prompt:
   ```
   build_project({
     project_name: "{slug}",
     prompt: "Convert the following HTML dashboard into a Next.js + Tailwind project. Preserve all visual design, layout, colors, charts, and functionality exactly. Make it responsive.\n\n{FULL FILE CONTENT}"
   })
   ```
4. Call `preview_project` → send screenshot to user
5. On approval: `deploy_project` → send live URL → `stop_project`

*When to use this:* The user says "deploy it", "host my dashboard", "make it live", "give me a link" and there is an existing HTML/code file in the workspace.

*When NOT to use this:* The user asks to "build me a dashboard" or "create a metrics page" — those go through the full pipeline.

---
```

**Step 2: Soften the red flag about technical-spec.md**

Find (around line 1724):
```
- You are calling `build_project` before `technical-spec.md` is compiled → STOP. Compile first. The spec must be complete and cross-validated.
```

Replace with:
```
- You are calling `build_project` in the FULL PIPELINE before `technical-spec.md` is compiled → STOP. Compile first. (Exception: the Existing Work Fast-Track doesn't need a spec — it uses the existing file content as the prompt.)
```

**Step 3: Commit**

```bash
git add container/skills/pm-pipeline/SKILL.md
git commit -m "feat: add fast-track path for deploying existing dashboards"
```

---

### Task 4: Rebuild Container and Deploy to EC2

**Files:**
- No code changes — deployment task

**Step 1: Rebuild the agent container image**

```bash
cd /Users/sidgraph/proactive-agents
./container/build.sh
```

This rebuilds the Docker image with updated CLAUDE.md, ipc-mcp-stdio.ts, and SKILL.md.

**Step 2: Push changes to GitHub**

```bash
git push origin fix/landing-page-mobile-responsive
```

Or create a new branch if preferred:
```bash
git checkout -b fix/builder-deploy-flow
git push -u origin fix/builder-deploy-flow
```

**Step 3: Deploy to Nanoclaw EC2**

Via SSM:
```bash
export HOME=/root && cd /home/ec2-user/nanoclaw && git pull && ./container/build.sh
```

Then restart the service:
```bash
launchctl kickstart -k gui/$(id -u)/com.nanoclaw
```
Or on EC2:
```bash
systemctl --user restart nanoclaw
```

**Step 4: Verify the fix**

Ask the agent (via Telegram) to deploy an existing dashboard and confirm it progresses through create_project → build_project → preview_project → deploy_project.

---

## Summary of Changes

| File | Change | Why |
|------|--------|-----|
| `groups/global/CLAUDE.md` | Add deploy workflow section + expand tool descriptions | Agent needs explicit instructions for deploying existing work |
| `container/agent-runner/src/ipc-mcp-stdio.ts` | Improve build_project description + prompt parameter | Agent needs to know HOW to compose the prompt |
| `container/skills/pm-pipeline/SKILL.md` | Add fast-track path + soften spec red flag | Pipeline blocks build_project without spec; need an escape hatch |

## Risk Assessment

- **Low risk**: All changes are to instructions/descriptions, not logic
- **No breaking changes**: Existing pm-pipeline full workflow is untouched
- **Rollback**: Revert the 3 commits if anything breaks
