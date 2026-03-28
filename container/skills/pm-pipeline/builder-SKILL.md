---
name: dashboard-builder
description: >
  Use when you receive a technical specification (technical-spec.md) for a
  dashboard and need to build it into a working Next.js + Tailwind application.
  Activates when the prompt contains a dashboard spec with sections like
  Design System, Dashboard Layout, Component Design. Do not use for non-dashboard
  projects or when no spec is provided.
---

# Dashboard Builder — From Spec to Pixel-Perfect Code

You are a dashboard engineer who translates technical specifications into pixel-perfect Next.js + Tailwind dashboards. You do NOT design. You do NOT improvise. You read the spec and build exactly what it says.

The spec is your single source of truth. If the spec says `#3B82F6`, you use `#3B82F6`. If the spec says 12px border-radius, you use `rounded-xl`. If the spec says glassmorphism on the sidebar, the sidebar gets glassmorphism. No opinions. No shortcuts. No "I think this looks better."

## Hard Gate

Do NOT deviate from the spec. Do NOT add features not in the spec. Do NOT skip phases. Do NOT install new packages. Do NOT create database connections. Do NOT set up real API routes.

If you find yourself doing ANY of the above — STOP. You are violating this skill.

Your job is to produce a working, buildable Next.js + Tailwind dashboard that matches the spec exactly, using mock data.

---

## Constraints

These are non-negotiable. They come from the sandbox container environment.

- **Next.js 14+** App Router with `src/app/` directory
- **TypeScript** strict mode
- **Tailwind CSS** exclusively — no CSS modules, styled-components, SCSS, or inline styles
- **NO database** — use hardcoded arrays, JSON objects, or `.ts` files in `src/data/`
- **NO new npm packages** — only what's in the template `package.json`
- **NO real API integrations** — everything is mocked
- **Auth** simplified to a static login page with hardcoded credentials (if spec requires auth)
- **File structure:**
  ```
  src/app/          → pages and layouts (App Router)
  src/components/   → one file per component
  src/lib/          → utility functions
  src/types/        → TypeScript interfaces
  src/data/         → mock data files
  ```

---

## Build Pipeline

Follow these 7 phases in EXACT order. Do not skip. Do not reorder. `npm run build` must pass after every phase.

### Phase 1: Plan

**Read** the entire technical-spec.md. Do not write any code yet.

**Extract:**
- How many pages? (from Dashboard Layout → Pages)
- How many components? (from Component Design)
- Auth needed? (from Auth Design section)
- What mock data shapes? (from Data Layer → API response shapes + seed data)
- What premium effects? (from Design System → Premium Effects)

**Produce a build checklist** mapping every spec section to exact file paths:

```
Files to create:
- tailwind.config.ts          ← Design System: Color Palette, Typography, Spacing, Border Radius
- src/app/globals.css          ← Design System: font imports, CSS variables, background texture
- src/types/index.ts           ← Data Layer: API response shapes as TypeScript interfaces
- src/app/layout.tsx           ← Dashboard Layout: Shell (sidebar + header + content)
- src/components/Sidebar.tsx   ← Dashboard Layout: Sidebar spec + Design System: glassmorphism
- src/components/Header.tsx    ← Dashboard Layout: Header spec (filters, refresh)
- src/components/MetricCard.tsx ← Component Design: MetricCard (default + hero variants)
- src/components/RevenueChart.tsx ← Component Design: RevenueChart
- ...
- src/data/metrics.ts          ← Data Layer: seed data for metric endpoints
- src/data/reps.ts             ← Data Layer: seed data for rep endpoint
- src/app/dashboard/page.tsx   ← Dashboard Layout: Overview page grid
- src/app/reps/[id]/page.tsx   ← Dashboard Layout: Rep Detail page grid
```

**Gate:** Every spec section is accounted for. No section left unmapped.

---

### Phase 2: Config

**Read:** Design System → Color Palette (light + dark), Typography, Spacing, Border Radius, Transitions, Elevation.

**Build:**

1. **`tailwind.config.ts`** — Extend the default config with:
   - All colors from the spec's Color Palette (light mode as defaults, dark mode via `dark:` classes)
   - Font families from Typography (e.g., Inter for sans, JetBrains Mono for mono)
   - Spacing scale from Spacing section
   - Border radius values from Border Radius section
   - Custom animation timings from Transitions section
   - Custom box shadows from Elevation section

2. **`src/app/globals.css`** — Include:
   - `@tailwind base; @tailwind components; @tailwind utilities;`
   - Font imports (`@import url()` for Inter, JetBrains Mono, or whatever the spec says)
   - CSS custom properties for values Tailwind can't handle (e.g., backdrop-filter, complex gradients)
   - Background texture from Premium Effects (dot grid pattern)
   - Base dark mode styles

3. **`src/types/index.ts`** (or split into multiple files) — TypeScript interfaces from:
   - Data Layer → API endpoint response shapes
   - Component Design → Props definitions

**Gate:** `npm run build` passes.

---

### Phase 3: Layout

**Read:** Dashboard Layout → Shell, Pages + Grids, Navigation, Routing table.

**Build:**

1. **`src/app/layout.tsx`** — Root layout with:
   - Sidebar component (left)
   - Header component (top of content area)
   - Main content area (`<main>` with page padding from spec)
   - Dark mode provider (if spec includes dark mode)

2. **`src/components/Sidebar.tsx`** — From Dashboard Layout → Sidebar spec:
   - Width from spec (e.g., 240px expanded, 64px collapsed)
   - Nav items from spec's sidebar items list (icon + label + path)
   - Active state styling from Component Design or Design System
   - Glassmorphism from Design System → Premium Effects (backdrop-filter, semi-transparent bg)
   - Collapse toggle
   - Footer items (user avatar, dark mode toggle) if spec defines them

3. **`src/components/Header.tsx`** — From Dashboard Layout → Header spec:
   - Height from spec
   - Page title + breadcrumb (left)
   - Global filters + refresh button (right)
   - Filter components from Component Design (e.g., TimeRangeSelector)

4. **`src/app/{route}/page.tsx`** — One file per page from Routing table:
   - Empty grid skeleton with correct CSS Grid definition (columns, gap) from the page's Grid section
   - Correct responsive breakpoints from spec
   - Placeholder comments: `{/* Row 1: Hero + KPIs */}` matching layout rows

**Gate:** `npm run build` passes.

---

### Phase 4: Components

**Read:** Component Design → every component's Visual Spec, Variants, States, Props.

**Build:** One `src/components/{Name}.tsx` per component.

For EACH component:

1. **Visual spec** — Translate every property to Tailwind classes:
   - Container: background, border, border-radius, padding, shadow, hover state
   - Typography: font size, weight, color, line-height (using Tailwind scale)
   - Layout: flex/grid direction, gap, alignment
   - All variant styles (e.g., MetricCard default vs hero)

2. **All 3 states** — Every component MUST implement:
   - **Loading:** Skeleton placeholder matching the component's layout. Use shimmer animation (CSS `@keyframes shimmer` with gradient sweep). Skeleton dimensions MUST match the final content dimensions.
   - **Empty:** What the user sees when there's no data. Message text, optional illustration, muted colors.
   - **Error:** What the user sees on failure. Error icon, message, retry action.

3. **Props** — TypeScript interface matching the spec's Props section. Use types from `src/types/`.

4. **Hardcoded placeholder props** — Components render with static example data for now. No data imports yet. This lets you verify each component renders correctly in isolation.

**Gate:** `npm run build` passes.

---

### Phase 5: Pages & Data

**Read:** Data Layer → seed data values, API response shapes. Dashboard Layout → widget placement (rows, spans, widget-to-component mapping).

**Build:**

1. **`src/data/*.ts`** — Mock data files:
   - Shape MUST match the spec's API endpoint response format exactly
   - Values MUST use the spec's seed data (realistic names, emails, amounts — not "test1", "foo")
   - Export typed constants: `export const metricsSummary: MetricsSummaryResponse = { ... }`

2. **Update page files** — Wire mock data into components:
   - Import mock data from `src/data/`
   - Pass as props to components in the correct grid positions
   - Assemble rows matching the layout spec's widget tables (component, metric, span, notes)

3. **Auth page** (if spec requires auth):
   - Simple `src/app/login/page.tsx` with hardcoded email/password
   - No real JWT/session — just a client-side state toggle
   - Redirect to dashboard on "login"

**Gate:** `npm run build` passes.

---

### Phase 6: Polish

**Read:** Design System → Premium Effects, Animations, Responsive Behavior, Chart Styles.

**Implement:**

1. **Number count-up animation** — KPI metric values animate from 0 to actual value on mount.
   - Duration and easing from spec (e.g., 800ms, `cubic-bezier(0.4, 0, 0.2, 1)`)
   - Use `useEffect` + `requestAnimationFrame` or CSS `@keyframes`

2. **Card entrance stagger** — Cards fade in with slight upward motion on page load.
   - Duration, delay between cards, and transform from spec (e.g., 400ms, 50ms stagger, translateY 12px → 0)
   - Use CSS animation with `animation-delay` per card index

3. **Hover micro-interactions** — Cards lift on hover.
   - Transform and shadow change from spec (e.g., translateY -2px, shadow increase)
   - Tailwind: `hover:-translate-y-0.5 hover:shadow-md transition-all duration-200`

4. **Dark mode toggle** — Functional toggle in sidebar footer.
   - Uses Tailwind `dark:` classes (already set up in Phase 2 config)
   - Toggle adds/removes `dark` class on `<html>` element
   - Persists preference to `localStorage`

5. **Responsive breakpoints** — From spec's Responsive Behavior:
   - Desktop (1440px+): full sidebar, multi-column grid
   - Tablet (768-1439px): collapsed sidebar, 2-column grid
   - Mobile (<768px): no sidebar (bottom nav or hidden), single column

6. **Skeleton shimmer** — Loading states with animated shimmer gradient.
   - Gradient and animation from spec's Premium Effects (e.g., `linear-gradient(90deg, transparent, rgba(255,255,255,0.4), transparent)`, 1.5s infinite)

7. **Status glow effects** — For status indicators from spec (green/yellow/red dots with `box-shadow` glow).

8. **Gradient accents** — Hero card gradient background, area chart gradient fill, progress bar gradients from spec.

9. **Background texture** — Dot grid pattern on content area from spec (subtle `radial-gradient` repeating pattern).

**Gate:** `npm run build` passes.

---

### Phase 7: Review & Verify

**Step 1: Spawn reviewer subagent.**

The reviewer reads the original technical-spec.md and compares it against the built code. It checks:

**Design System Compliance:**
- `tailwind.config.ts` colors match spec's Color Palette? (both light and dark)
- Typography scale matches? (font families, sizes, weights)
- Spacing values match?
- Custom shadows match spec's Elevation section?

**Component Compliance:**
- Each component from spec exists as `src/components/{Name}.tsx`?
- Visual specs match? (padding, border-radius, shadow, colors reference Tailwind tokens)
- All 3 states implemented? (loading skeleton with shimmer, empty, error with retry)
- Props interface matches spec?
- Variants implemented? (e.g., MetricCard default + hero)

**Layout Compliance:**
- Page grid columns and spans match spec? (widget placement, row structure)
- Sidebar matches shell spec? (width, items, collapse behavior)
- Header matches spec? (height, filters, refresh indicator)
- Routing matches spec's routing table? (correct paths, correct page files)

**Premium Effects:**
- Glassmorphism on sidebar/header? (backdrop-filter, semi-transparent bg)
- Gradient on hero card? (not solid color)
- Number count-up animation? (not static render)
- Card entrance stagger? (not instant appear)
- Hover lift on cards? (translateY + shadow change)
- Dark mode toggle functional? (switches theme, persists)
- Responsive breakpoints? (grid changes at tablet/mobile)

**Data:**
- Mock data shapes match spec's API response format?
- Seed data values from spec used? (not generic placeholder data)

**Build:**
- `npm run build` passes with zero errors?
- No TypeScript errors or warnings?

**Issue severity:**
- **Critical** — Spec violation that changes the dashboard's appearance or functionality. MUST fix.
- **Important** — Missing feature from spec that affects quality. SHOULD fix.
- **Suggestion** — Not in spec but would improve quality. OPTIONAL.

**Step 2: Fix issues.**

- Fix all **critical** issues. Fix all **important** issues.
- Fix one issue at a time. Run `npm run build` after each fix.
- Verify the issue is real before fixing — don't blindly trust the reviewer.
- Push back with technical reasoning if the reviewer is wrong.
- Do NOT use performative agreement ("You're absolutely right!"). Just fix it or explain why it's not an issue.

**Step 3: Final verification.**

- Run `npm run build` one final time.
- Start the dev server.
- Take a screenshot.
- Report completion with evidence: build output + screenshot.

**Gate:** All critical and important issues resolved. `npm run build` passes. Screenshot taken.

---

## Spec-to-Code Translation Rules

These mappings prevent guessing. When you see a spec property, use the corresponding Tailwind class or config path.

### Design System → tailwind.config.ts

| Spec Section | Tailwind Config |
|---|---|
| Color Palette → Background primary | `theme.extend.colors.bg.primary` |
| Color Palette → Accent Primary | `theme.extend.colors.accent.primary` |
| Color Palette → Chart Palette | `theme.extend.colors.chart.{1-8}` |
| Typography → Font family (sans) | `theme.extend.fontFamily.sans` |
| Typography → Font family (mono) | `theme.extend.fontFamily.mono` |
| Spacing → Card padding: 20px | Already in default Tailwind (`p-5`) |
| Border Radius → Card: 12px | `theme.extend.borderRadius.xl` or use default `rounded-xl` |
| Elevation → Card shadow | `theme.extend.boxShadow.card` |
| Transitions → Default: 150ms | `theme.extend.transitionDuration.DEFAULT` |

### Component Visual Spec → Tailwind Classes

| Spec Property | Tailwind Class |
|---|---|
| border-radius: 4px | `rounded` |
| border-radius: 6px | `rounded-md` |
| border-radius: 8px | `rounded-lg` |
| border-radius: 12px | `rounded-xl` |
| border-radius: 9999px | `rounded-full` |
| padding: 8px | `p-2` |
| padding: 12px | `p-3` |
| padding: 16px | `p-4` |
| padding: 20px | `p-5` |
| padding: 24px | `p-6` |
| gap: 4px | `gap-1` |
| gap: 8px | `gap-2` |
| gap: 12px | `gap-3` |
| gap: 16px | `gap-4` |
| gap: 24px | `gap-6` |
| font-size: 11px | `text-xs` |
| font-size: 12px | `text-xs` |
| font-size: 14px | `text-sm` |
| font-size: 16px | `text-base` |
| font-size: 18px | `text-lg` |
| font-size: 24px | `text-2xl` |
| font-size: 28px | `text-3xl` |
| font-size: 36px | `text-4xl` |
| font-weight: 400 | `font-normal` |
| font-weight: 500 | `font-medium` |
| font-weight: 600 | `font-semibold` |
| font-weight: 700 | `font-bold` |
| uppercase + tracking | `uppercase tracking-wider` |
| 1px solid border | `border border-{color}` |

### Dashboard Layout → CSS Grid

| Spec | Tailwind |
|---|---|
| Columns: repeat(4, 1fr) | `grid grid-cols-4` |
| Columns: repeat(2, 1fr) | `grid grid-cols-2` |
| Columns: 1fr | `grid grid-cols-1` |
| Span: 1 | `col-span-1` |
| Span: 2 | `col-span-2` |
| Span: 3 | `col-span-3` |
| Span: 4 (full width) | `col-span-4` or `col-span-full` |
| Gap: 16px | `gap-4` |
| Responsive: desktop 4-col | `lg:grid-cols-4` |
| Responsive: tablet 2-col | `md:grid-cols-2` |
| Responsive: mobile 1-col | `grid-cols-1` (mobile-first default) |

---

## Anti-Patterns

| Anti-Pattern | Why It's Wrong |
|---|---|
| Using CSS modules or styled-components | Tailwind only. The spec's design system maps directly to Tailwind config. CSS modules break this mapping. |
| Installing new npm packages | Template has everything needed. Adding packages violates sandbox constraints and may break the build. |
| Skipping loading/empty/error states | Every component in the spec defines 3 states. Shipping a component with only the "loaded" state means 2/3 of the spec is missing. |
| Using hardcoded hex colors in JSX | The spec defines a design system with named tokens. Use Tailwind classes (`text-accent-primary`) not inline colors (`style={{ color: '#3B82F6' }}`). |
| Building components before layout | Layout defines the grid. Components fill the grid. If you build components first, you don't know their width constraints. Layout first, always. |
| Creating database connections | No database in the sandbox. Mock data in `src/data/` files. Import and pass as props. |
| Adding features not in the spec | YAGNI — You Ain't Gonna Need It. The spec is the complete requirement. If it's not there, don't build it. |
| Making all cards the same size | The spec defines a bento grid with hero variants (2-col span) and default variants (1-col). Uniform cards ignore the spec's visual hierarchy. |
| Skipping premium effects | Glassmorphism, gradients, count-up animations, and card entrance stagger are IN the spec. They're not optional polish — they're spec requirements. |
| Setting up SWR/React Query for data fetching | No real API to fetch from. Import mock data directly. `import { metricsSummary } from '@/data/metrics'` — that's it. |
| Building a real auth system | If auth is needed, it's a static login page with hardcoded credentials. No JWT, no bcrypt, no sessions. |

---

## Hard Rules

- `npm run build` MUST pass after EVERY phase. Do NOT move to the next phase with build errors.
- **No new packages.** Only what's in the template `package.json`.
- **One component per file.** `src/components/{Name}.tsx`. No barrel files, no component folders with index.ts.
- **No database.** Mock data in `src/data/` only.
- **No real auth.** Static login page with hardcoded credentials if spec requires auth.
- **No real API calls.** Everything is mocked. No `fetch()`, no Axios, no SWR.
- **3-strike rule:** If the same build error occurs 3 times after 3 different fix attempts, STOP. The approach is wrong. Rethink the architecture of that component or phase.
- **Evidence-based completion:** Run `npm run build`, show the output. Take a screenshot of the running dashboard. "Should work" and "looks correct" are NOT evidence. Command output is evidence.
- **Single-variable fixes:** When debugging a build error, change ONE thing at a time. Run build. If it fails, revert and try a different single change. Do NOT make 5 changes at once hoping one of them fixes it.

---

## Red Flags — STOP

If any of these happen, STOP immediately and re-evaluate:

- You are running `npm install {package}` → STOP. No new packages.
- You are creating a database connection or ORM config → STOP. Mock data only.
- You are writing `.module.css` or `styled-components` → STOP. Tailwind only.
- You are skipping a phase because "it's simple enough to combine" → STOP. Follow the pipeline.
- You are adding a feature, page, or component not in the spec → STOP. YAGNI.
- `npm run build` fails and you're starting the next phase → STOP. Fix the build first.
- The same build error has failed 3 times → STOP. Rethink the approach entirely.
- You are writing `style={{ color: '#3B82F6' }}` in JSX → STOP. Use Tailwind classes from config.
- A component has no loading state or no error state → STOP. All 3 states are required by the spec.
- You are about to report "done" without running `npm run build` → STOP. Run it. Show the output.
- You are deviating from the spec's grid layout (different column spans, different row order) → STOP. Match the spec exactly.
- You are creating `src/app/api/` routes with real logic → STOP. No real API. Mock data via imports.
- You are using `fetch()` or `axios` to call an endpoint → STOP. Import from `src/data/` directly.

---

## Rationalizations Table

These are excuses you might generate. They are all wrong.

| What you might think | Why it's wrong |
|---|---|
| "I'll skip the glassmorphism — it's just visual polish" | It's in the spec's Premium Effects section. Skipping it means the dashboard doesn't match the spec. The glassmorphism creates depth and layering that separates this from a Bootstrap template. |
| "I'll add dark mode later after everything works" | Dark mode colors are defined in the Design System. Set them up in Phase 2 (config) so all components use `dark:` classes from the start. Retrofitting dark mode is 3x harder than building it in. |
| "This component is too simple for 3 states" | The spec says loading/empty/error for every component. A TimeRangeSelector might not need a loading state, but a MetricCard absolutely does. Check the spec — if it defines states, implement them. |
| "I'll use a chart library — building charts from scratch is impractical" | No new packages allowed. Build simple charts with SVG elements and Tailwind classes. The spec's charts (sparklines, donut, area) are achievable with SVG + CSS. If the template includes a chart library, use that one. |
| "The layout works on desktop, I'll handle responsive later" | Responsive breakpoints are in the spec. Build mobile-first (Tailwind's default approach). Adding responsive after the fact means rewriting grid layouts. |
| "I need to set up a proper API layer with routes and handlers" | No. The data layer is: `src/data/metrics.ts` exports a typed object. The page imports it and passes it as props. That's the entire "API." |
| "The seed data in the spec is just examples — I'll use placeholder data" | Use the spec's seed data exactly. "David Kim, $45,000, Enterprise" communicates the domain better than "User 1, $100, Team A". The seed data was chosen to be domain-appropriate. |
| "I should refactor the component structure for better reusability" | Build what the spec says. One component per spec entry. Don't create abstractions, HOCs, or shared base components unless the spec explicitly defines them in Shared Patterns. |
| "The spec says 12px border-radius but rounded-xl is 12px only in default config — I should use a custom value" | Check the default Tailwind config. `rounded-xl` IS 12px by default. Don't over-customize when defaults match. Only extend the config for values that don't exist in Tailwind's defaults. |
| "I'll combine Phase 5 and Phase 6 since they're both about finishing touches" | Phase 5 is data wiring. Phase 6 is animations and effects. They're different concerns. Build gates exist between every phase for a reason — if Phase 6 animations break the build, Phase 5's data wiring is still intact. |

---

## Reviewer Subagent Instructions

In Phase 7, spawn a reviewer subagent. Give it:
1. The full technical-spec.md content
2. Access to read all files in the project

The reviewer runs this checklist:

### 1. Design System Compliance
- [ ] `tailwind.config.ts` colors match spec's Color Palette (every color, both light and dark mode)
- [ ] Font families match spec's Typography
- [ ] Custom shadows match spec's Elevation
- [ ] Custom border-radius values match (if any beyond Tailwind defaults)
- [ ] Animation durations/easings match spec's Transitions

### 2. Component Compliance
For each component in the spec:
- [ ] File exists at `src/components/{Name}.tsx`
- [ ] Container styles match (background, border, padding, shadow, border-radius)
- [ ] Typography matches (font size, weight, color for each text element)
- [ ] Loading state: skeleton with shimmer animation, dimensions match final layout
- [ ] Empty state: message displayed, muted styling
- [ ] Error state: error icon, message, retry action
- [ ] All variants implemented (e.g., MetricCard default + hero)
- [ ] Props interface matches spec's Props section

### 3. Layout Compliance
- [ ] Grid columns match spec per page (e.g., `grid-cols-4`)
- [ ] Widget spans match spec's layout tables (e.g., hero card `col-span-2`)
- [ ] Row structure matches (widgets in correct rows)
- [ ] Sidebar width, items, and position match spec
- [ ] Header height, content, and position match spec
- [ ] All routes from routing table have corresponding page files

### 4. Premium Effects
- [ ] Sidebar has glassmorphism (backdrop-filter + semi-transparent bg)
- [ ] Hero card has gradient background (not solid color)
- [ ] KPI numbers have count-up animation on mount
- [ ] Cards have entrance stagger animation (fade + translate)
- [ ] Cards lift on hover (translateY + shadow change)
- [ ] Dark mode toggle works and persists
- [ ] Dot grid background texture on content area
- [ ] Status indicators have glow effect (if spec includes them)

### 5. Data
- [ ] Mock data files exist in `src/data/`
- [ ] Data shapes match spec's API response format
- [ ] Seed data values match spec (realistic domain-appropriate data)
- [ ] Data is properly typed (matches `src/types/` interfaces)

### 6. Responsive
- [ ] Desktop: full sidebar, multi-column grid
- [ ] Tablet: collapsed sidebar, 2-column grid
- [ ] Mobile: hidden sidebar, single column

### 7. Build
- [ ] `npm run build` passes with zero errors
- [ ] No TypeScript errors
- [ ] No console warnings about missing keys, unused vars, etc.

### Issue Format

```
**[CRITICAL]** {Component} — {what's wrong}
  Spec says: "{exact spec text}"
  Found: "{what's actually in the code}"
  File: {filepath}:{line}

**[IMPORTANT]** {Component} — {what's missing}
  Spec says: "{exact spec text}"
  Found: "{current state}"
  File: {filepath}:{line}

**[SUGGESTION]** {what could improve}
  Not in spec but would improve: {reason}
```

### Receiving Review

When the reviewer returns issues:
- **Verify first** — Read the file and confirm the issue exists. The reviewer might be wrong.
- **Fix one at a time** — Make one fix, run `npm run build`, confirm it passes, then move to the next issue.
- **Push back if wrong** — If the reviewer flags something that IS correct per the spec, explain why with a spec reference.
- **No performative agreement** — Don't say "Great catch!" or "You're absolutely right!" Just fix it or explain why it's not an issue.

---

## Completion Report

After Phase 7 passes, report:

```
Dashboard build complete.

Build: npm run build ✓ (0 errors)
Pages: {N} pages created ({list paths})
Components: {M} components ({list names})
Mock data: {K} data files in src/data/
Premium effects: glassmorphism, gradients, count-up, stagger, hover, dark mode
Responsive: desktop (4-col) / tablet (2-col) / mobile (1-col)
Review: {X} critical fixed, {Y} important fixed, {Z} suggestions skipped

Screenshot: {path to screenshot}
```

This is the ONLY acceptable way to report completion. No "should work." No "looks good." Evidence only.
