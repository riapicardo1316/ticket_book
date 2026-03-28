---
name: email-research-workflow
description: Automated email research and analysis. When a Gmail message arrives, classify it, research the sender/company, generate an xlsx report on Drive, and send a WhatsApp summary with a draft reply.
---

# Email Research & Analysis Workflow

When you receive a message from a Gmail channel (JID starts with `gmail:`), follow this workflow.

## Step 1: Classify the Email

Determine the email type based on subject, body, and attachment types:

| Type | Signals |
|------|---------|
| Pitch deck | PDF/PPTX attachment + subject contains "deck", "pitch", "investment", "series", "raise" |
| Vendor/sales proposal | Subject contains "proposal", "quote", "pricing", "demo", "trial" |
| Client brief/RFP | Subject contains "RFP", "brief", "requirements", "project", "scope" |
| Meeting request | Subject contains "meeting", "call", "sync", "catch up", "coffee", or has calendar attachment |
| General business | Everything else |

## Step 2: Parse Attachments (if any)

For PDF attachments, write a script and run it:
```bash
node -e "
const pdf = require('pdf-parse');
const fs = require('fs');
const data = fs.readFileSync('/workspace/group/attachment.pdf');
pdf(data).then(d => console.log(d.text.slice(0, 10000)));
"
```

For large PDFs (50+ pages), parse in chunks and summarize.

If unsupported format (docx, zip, etc.), note it in the report and analyze the email body only.

## Step 3: Deep Research

Use WebSearch and WebFetch for each dimension based on email type:

**All types:**
- Sender name + "LinkedIn" — role, company, background
- Company name — website, size, industry, recent news
- Company name + "Twitter" OR "X" — social presence

**Pitch deck additionally:**
- Company name + "competitors"
- Market/industry + "market size"
- Founding team names + background
- Company name + "funding", "traction"
- Verify claims from the deck against public data

**Vendor/sales proposal additionally:**
- Product name + "alternatives", "competitors"
- Product name + "reviews", "case studies"
- Product name + "pricing comparison"

**Client brief/RFP additionally:**
- Industry + "similar projects"
- Scope terms + "timeline benchmarks"
- Client company + "recent projects"

**Meeting request additionally:**
- All attendee names + "LinkedIn"
- Agenda topics background

## Step 4: Generate XLSX Report

### 4a. Ensure Drive folder

```
Call mcp__nanoclaw__drive_ensure_folder with folder_path: "YYYY-MM/Reports"
```

Use current year-month, e.g., "2026-03/Reports".

### 4b. Check for existing workbook

If you know the file ID of the existing month's workbook, download it with `mcp__nanoclaw__drive_download`. If creating a new one, skip this step.

### 4c. Generate the workbook

Write a Node.js script to `/workspace/group/generate-report.js` and run it via Bash. Use the `exceljs` package.

The workbook should contain:

**Master "Dashboard" sheet** — append one row per email:

| Column | Content |
|--------|---------|
| Date | Email received date |
| Sender | Name + email |
| Company | Sender's company |
| Email Type | Classification |
| Subject | Email subject line |
| Research Score | 1-10 rating |
| Key Takeaway | One-line summary |
| Risk Flags | Notable concerns |
| Suggested Action | Recommended next step |
| Detail Sheet | Link to detail sheet |

**Detail sheet** (named "YYYY-MM-DD Sender-Name"):

- **Header block:** Sender, company, date, subject, email type
- **Email Summary:** 3-5 sentence distillation
- **Attachment Analysis:** Key points with page/slide references
- **Research Findings:** Organized by dimension (varies by type)
- **Social Context:** Sender role, company size, LinkedIn/X activity
- **Draft Response:** Suggested reply text
- **Metadata:** Sources used, confidence level, timestamp

### 4d. Upload to Drive

```
Call mcp__nanoclaw__drive_upload with:
  file_path: "/workspace/group/YYYY-MM-research-report.xlsx"
  drive_folder_path: "YYYY-MM/Reports"
  file_name: "YYYY-MM-research-report.xlsx"
```

Save the returned `webViewLink` for the WhatsApp summary.

## Step 5: Check Calendar (if meeting implied)

If the email type is "Meeting request" or the body suggests scheduling:

```
Call mcp__nanoclaw__calendar_check with:
  start_date: today's date
  end_date: 7 days from today
```

Format the free slots for inclusion in the WhatsApp summary.

## Step 6: Send WhatsApp Summary

Use `mcp__nanoclaw__send_message` with this format:

```
New Email Analyzed

From: [Sender Name] ([Company])
Type: [Classification]
Subject: [Subject]

Key Takeaway: [2-3 sentences summarizing findings]

Risk Flags: [Notable concerns or "None"]

Research Score: [X/10]

Full Report: [Drive webViewLink]

Calendar: [Free slots or "No meeting requested"]

---
Draft Reply:
"[Suggested response text]"
---

Reply with:
SEND - send the draft as-is
EDIT: [your changes] - modify then send
SCHEDULE: [time] - also create calendar event
SKIP - don't reply
```

## Step 7: Handle User Response

When the user replies:

**SEND** — Call `mcp__nanoclaw__gmail_send_reply` with the draft reply as-is.

**EDIT: [changes]** — Incorporate the user's changes into the draft, then call `mcp__nanoclaw__gmail_send_reply`.

**SCHEDULE: [time]** — Call `mcp__nanoclaw__gmail_send_reply` to send the email, then call `mcp__nanoclaw__calendar_create` to create a calendar event at the specified time.

**SKIP** — Acknowledge and take no action. The report is already on Drive.

## Important Notes

- Always use `mcp__nanoclaw__send_message` for WhatsApp output (not your regular text output)
- Research score: 1-3 low confidence, 4-6 moderate, 7-10 high confidence
- If Drive upload fails, save the xlsx locally and note the failure in WhatsApp summary
- If any Google API call fails, continue with available data and report what worked
- Keep research focused — aim for 5-7 WebSearch calls per email maximum
- For repeat senders, mention previous interactions if their name appears in earlier reports
