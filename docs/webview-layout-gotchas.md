# WebView Layout Gotchas (Landing Page)

> **Why this file exists:** the landing page repeatedly looked "broken" on the
> desktop inline webview even though the CSS looked correct. Each round of
> "fixes" seemed to do nothing until the real root causes were pinned down with
> a runtime diagnostic. This document records exactly what was wrong and the
> rules to follow so it does not regress in future edits.

---

## Symptoms seen

1. A large empty space below the landing content on desktop.
2. Landing content stuck in the top corner instead of centered.
3. The 2×2 feature card grid shifted left of the page axis.
4. The description text left-aligned while title/cards/button were centered.

All four share the same root: **this webview ignores or misapplies parts of the
standard flexbox centering model**, and `getComputedStyle()` can lie about it.

---

## Root causes & fixes

### 1. Body stretched to full viewport height → dead space

- `body { min-height: 100dvh }` in the base CSS forced the document to fill the
  viewport even when the content was short, leaving a band of empty background
  below the landing.
- **Fix:** base CSS defaults to content sizing; full height is opt-in:
  ```css
  body { min-height: auto; }
  body.webview-expanded { min-height: 100dvh; }
  ```
  JS toggles `document.body.classList.toggle('webview-expanded', expanded)`.
  The inline webview never stretches by default, so a missed/late JS signal
  cannot reintroduce the dead space.

### 2. Landing content not vertically centered

- The landing is a flex column with `min-height: 100dvh`. Without
  `justify-content: center` the content pinned to the top ("corner look").
- **Fix:** keep `min-height: 100dvh` **and** `justify-content: center` on
  `#landing-page` (content top-aligned was the bug; centered is intentional).
- The mobile media query (`#landing-page { min-height: auto !important }`)
  already restores content sizing on small screens.

### 3. `width:100% + max-width` flex items are left-shifted

- **This is the big one.** In this webview, a flex item with `width:100%` and a
  `max-width` cap can be laid out against the **left edge** instead of being
  centered by `align-items: center` on the parent.
- It affected the card grid *and* the description paragraph (both are
  `width:100%` + `max-width` items).
- **Fix:** center these items with **auto margins**, which the flexbox spec
  guarantees regardless of `align-items`:
  ```css
  /* e.g. on the card grid and the description paragraph */
  margin: 0 auto 22px;   /* or p.style.marginLeft/Right = 'auto' */
  ```
  Content-sized items (title, button) center fine with `align-items: center`
  alone; only the `width:100%` + `max-width` items need `margin: 0 auto`.

### 4. `text-align: center` reports `center` but does nothing

- `getComputedStyle(el).textAlign` returns the CSS value even when the property
  is **inert** (e.g., the element is a flex/grid container — `text-align` does
  not align flex/grid items). A diagnostic showed `TA=center DISP=block`, which
  proved `text-align` was applied correctly.
- The *visible* problem in the end was cause #3 (the box was off-axis), not
  `text-align`. Still, for safety the runtime enforcement forces both:
  ```ts
  p.style.textAlign = 'center'
  p.style.display   = 'block'  // text-align is inert on flex/grid/inline boxes
  p.style.marginLeft  = 'auto' // center the box itself
  p.style.marginRight = 'auto'
  ```

### 5. HTML changes do not hot-deploy; JS changes do

- The playtest **watch reliably rebuilds/upload the JS bundle**
  (`splash.js`), but the static **HTML shell can be stale/cached** — edits to
  `public/splash.html` often appeared to "do nothing" until a full
  `npm run clean && npm run playtest` restart.
- **Lesson:** for critical layout fixes, enforce them in JS (`splash.ts`) too,
  so the watch deploy carries them. Always restart the playtest after
  significant HTML-only changes.

---

## Rules for future edits (checklist)

1. **Never put `min-height: 100dvh` on `body` (or `html`) in base CSS.** Use the
   `body.webview-expanded` class for fullscreen only.
2. **Center `width:100% + max-width` flex items with `margin: 0 auto`**, not
   `align-items: center` — the webview can leave them left-shifted.
3. **If an element's text won't center:** check its computed `display`
   (`flex`/`grid`/`inline` make `text-align` inert). Force `display: block` and
   use `margin: 0 auto` on the box.
4. **Verify with the runtime badge pattern** when a "correct" style appears
   broken: read `getComputedStyle(el).textAlign` *and* `.display`, and confirm
   the JS bundle is actually running before trusting the HTML.
5. **HTML-only changes need `npm run clean && npm run playtest` + a hard
   refresh.** Prefer JS-based enforcement for anything that must deploy via the
   watch.
6. Keep the landing's single centered column: icon → title → description →
   card grid → button, all sharing the same `max-width: 440px` box and auto
   margins.

---

## Reference: current landing layout (as fixed)

- `#landing-page`: flex column, `align-items:center; justify-content:center;
  min-height:100dvh; text-align:center`.
- `#landing-mod-content`: flex column, `align-items:center; width:100%`.
- Description `<p>` and card grid: `width:100%; max-width:440px;
  margin:0 auto; text-align:center` (grid keeps `text-align:left` for card text).
- Runtime enforcement in `splash.ts` (`init`): sets `textAlign:center`,
  `display:block`, and auto left/right margins on landing paragraphs.
