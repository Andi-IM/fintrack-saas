---
name: modern-web-guidelines
description: Use when building, reviewing, or modernizing FinTrack web UI with current web platform guidance: semantic HTML, Baseline features, accessibility, responsive layout, forms, Core Web Vitals, images and fonts, client/server boundaries, security headers, privacy, and progressive enhancement. Also use when the user says modern web guidelines, modern web guidance, web platform, Baseline, or asks whether a browser feature is safe to use.
version: 1.0.0
---

# Modern Web Guidelines

Build for the modern web platform first, then let Next.js, React, and Tailwind
handle application structure. Prefer native browser capabilities over custom
JavaScript when they are accessible, supported, and simpler.

FinTrack currently uses Next.js 16, React 19, and Tailwind CSS 4. Verify the
installed versions in `frontend/package.json` before relying on framework
behavior; do not copy patterns from older Next.js or React releases.

## Feature support

- Prefer **Baseline Widely Available** features for production UI.
- Baseline Newly Available features need a deliberate fallback, feature query,
  or progressive-enhancement path.
- Check support before using new CSS, HTML, or JavaScript APIs. Do not assume a
  feature is safe because it works in the development browser.
- Use `@supports` for CSS enhancement and feature detection for JavaScript.
  Never use user-agent sniffing for layout or capability decisions.
- A polyfill needs a measured need. Do not add one for a decorative effect.

## Semantic HTML first

- Use landmarks and native elements: `header`, `nav`, `main`, `section`,
  `article`, `footer`, `button`, `a`, `form`, `label`, `input`, `select`,
  `textarea`, `table`, `details`, and `dialog` where they fit.
- A clickable `div` is a defect. Links navigate; buttons perform actions.
- Keep one clear `h1` per page and a heading order that matches the document
  outline. Do not choose heading levels for font size.
- Tables are for tabular financial data. Use real `th`, scope, captions or
  accessible names, and numeric alignment; do not rebuild tables from `div`s.
- Lists, definition lists, figures, and time elements should carry their
  native meaning when the content matches.

## Accessibility

- Every interactive element must be keyboard reachable, visibly focused, and
  operable without hover. Preserve logical tab order; do not use positive
  `tabindex` values.
- Every form control needs a persistent visible label. Placeholder text is not
  a label.
- Icon-only controls need an accessible name. Decorative icons and images need
  empty alternative text or `aria-hidden`.
- Use ARIA only when native HTML cannot express the pattern. Incorrect ARIA is
  worse than no ARIA.
- Announce asynchronous results that matter, such as save success, upload
  progress, validation summary, and destructive-action outcome, without moving
  focus unexpectedly.
- Body text contrast must be at least 4.5:1; large text and essential UI
  boundaries at least 3:1. Never communicate money status by color alone.
- Respect `prefers-reduced-motion`, `prefers-color-scheme`, forced-colors mode,
  text zoom, and narrow viewports. Touch targets should be at least 44 by 44
  CSS pixels where space allows.
- Test the keyboard path and accessible names for dialogs, menus, comboboxes,
  date pickers, and account selectors. Prefer the existing Radix/Base UI
  primitives over hand-rolled focus traps.

## Responsive layout

- Design from content and container size, not device names. Use fluid sizing,
  `minmax`, `clamp`, logical properties, and container queries when a component
  must adapt to its own space.
- Avoid fixed heights for text containers. Layout must survive 200% text zoom,
  long Indonesian labels, large currency values, and empty states.
- Prevent horizontal page scroll. Wide financial tables may scroll inside a
  labelled region with visible affordance, or transform only when meaning is
  preserved.
- Use safe-area insets for fixed mobile navigation and dialogs.
- Do not hide essential actions behind hover, swipe, or right-click.

## Forms and input

- Use the correct input type and attributes: `type`, `inputmode`,
  `autocomplete`, `name`, `required`, `min`, `max`, and `step` where relevant.
- Money inputs must make currency, decimal separator, and negative-value rules
  explicit. Never silently change a typed amount.
- Validate on the server authoritatively; use native and client validation for
  fast feedback. Error text must identify the field, the problem, and the fix.
- Preserve entered values after validation or network failure. Disable only the
  action that would duplicate a write, and show progress for uploads/imports.
- Destructive actions need clear object naming and confirmation proportional to
  impact. Do not use generic "Are you sure?" copy.
- File inputs must state accepted type and size before selection, validate both
  again on the server, and never trust the filename or MIME type alone.

## Performance and Core Web Vitals

- Protect LCP, INP, and CLS. Measure before optimizing and report the metric,
  route, device profile, and before/after value when claiming improvement.
- Server Components are the default. Add client components only for
  interactivity, browser APIs, or local state, and keep the client boundary as
  low in the tree as practical.
- Avoid waterfalls: fetch independent data in parallel, stream slow sections
  with meaningful fallbacks, and cache only data whose freshness rules are
  known.
- Reserve space for images, charts, tables, banners, and async content to
  prevent layout shift.
- Use `next/image` for raster images, explicit dimensions or aspect ratio,
  responsive `sizes`, and modern formats. Do not lazy-load the LCP image.
- Use `next/font` or self-hosted fonts with `font-display: swap`; subset where
  practical and avoid loading unused weights.
- Split heavy charts, editors, OCR, and document viewers from the initial route
  bundle. Do not import a whole library for one small function.
- Long lists need pagination, virtualization, or server filtering before they
  become an INP problem. Financial totals must state the filtered scope.

## CSS

- Use the existing Tailwind tokens and component conventions before adding raw
  values. New colors, spacing, radii, and shadows need a system reason.
- Prefer logical properties (`margin-inline`, `padding-block`, `inset-inline`)
  so layout survives direction changes.
- Use `:focus-visible`, `:has`, `:user-invalid`, cascade layers, container
  queries, and native nesting only with the support/fallback rules above.
- Avoid `!important`, global element overrides, arbitrary z-index values, and
  selectors that depend on fragile DOM order.
- Animation should explain state change, run on transform/opacity where
  possible, and stop or simplify under reduced motion.

## JavaScript and React

- Prefer URL state for shareable filters, pagination, tabs, and selected
  periods. Prefer server state tools for remote data and local state for
  ephemeral UI only.
- Do not duplicate server data into multiple stores without an ownership and
  invalidation rule.
- Effects synchronize with external systems; they are not a substitute for
  derived state, event handling, or data fetching architecture.
- Cancel or ignore stale async work when inputs change. Prevent duplicate
  submissions for financial writes.
- Use `Intl.NumberFormat`, `Intl.DateTimeFormat`, and Temporal-aware patterns
  where available for currency, dates, and time zones. State the time zone when
  a timestamp can cross a day boundary.
- Never parse money with floating-point arithmetic for storage or totals. Keep
  the database/API decimal contract intact through the UI.

## Security and privacy

- Treat all browser input as untrusted. Authorize every read and write on the
  server; hiding a button is not access control.
- Keep secrets server-only. Public environment variables must never contain
  service-role keys, access tokens, or private financial data.
- Prefer framework escaping over raw HTML. Any `dangerouslySetInnerHTML` needs
  sanitization, a named source, and a test.
- Set and preserve security headers appropriate to the deployment, including
  Content Security Policy, `X-Content-Type-Options`, Referrer Policy,
  Permissions Policy, and frame protection. Do not weaken CSP to make a widget
  work without naming the trade-off.
- Cookies that carry session state must be `HttpOnly`, `Secure`, and
  `SameSite` as strict as the flow allows.
- Collect the minimum analytics and error context needed. Never send account
  numbers, statement contents, receipt text, or transaction descriptions to
  analytics or client error reporting.

## Progressive enhancement and resilience

- Core navigation, reading financial data, and submitting essential forms
  should fail with a clear message, not a blank screen, when JavaScript, a
  third-party script, or one API dependency fails.
- Loading skeletons must match the final layout closely enough to avoid shift
  and must not trap screen-reader users in repeated announcements.
- Offline or installable behavior is a product decision, not a default. Add a
  service worker or manifest only with cache invalidation, update, logout, and
  private-data rules defined.
- External embeds and scripts need a loading, blocked, and failure state.

## Verification checklist

Before finishing web work, verify the affected route:

1. Keyboard-only path, focus visibility, labels, and accessible names.
2. Narrow mobile, desktop, 200% text zoom, long labels, and large amounts.
3. Loading, empty, error, unauthorized, duplicate-submit, and retry states.
4. LCP/INP/CLS risk from images, fonts, charts, tables, and client bundles.
5. Browser support and fallback for every newly used platform feature.
6. Server authorization, validation, secret boundary, and privacy of logs or
   analytics.
7. Existing tests plus a contract test when payload or response shape changed.

Report the route, viewport/device profile, checks run, and anything not
verified. Do not call a page accessible, fast, or modern from visual inspection
alone.
