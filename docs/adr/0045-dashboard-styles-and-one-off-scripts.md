# 0045. Dashboard styles, promo tile and audit tracking scripts

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The style sheet of the dashboard, the script that draws the store image, and the scripts of the December 2026 audit had decisions in comments.

## Decision

**Dashboard styles (`gui/src/styles.css`)**

- The palette is indigo and violet on a grid of 4 px, with Geist as the font. The dark theme is the default. `.content-light` turns the content area light. The sidebar is always dark.
- The background of a selected row is a transparent brand color, so that it can be read on dark surfaces.
- The dependency graph fills the page, so its page has no padding.

**Store image (`make-promo-tile.py`)**

- The background blends four corner colors. They were fitted to the tile of version 0.10.0 (error 4.7; a diagonal ramp had 19.7). Both sizes use the same colors.
- The small tile keeps the measured positions of version 0.10.0. Its shadow is about 0.81 bright at the lower edge and gone 18 px below. A pill is `x0, y0, x1, y1`.
- The large image is laid out for 2.5:1 and centered. A scaled small tile left half of it empty.
- The Chrome Web Store wants 24-bit RGB without transparency.

**Audit tracking scripts (`docs/analysis/salesforce-currency-audit-2026-12/build`)**

- `PLAYBOOK.md` describes each script. They use the REST API through `gh`, which must be signed in. Only `seed-tracking.mjs --apply` and `update-tracker.mjs` change anything on GitHub.
- Writes are 1.2 seconds apart and repeated up to three times after a rate limit. No test waits that long.
- `seed-tracking.mjs` checks every text before its first write. It can be run again: a work item is known by the id in its title (`[N1]`, or `[N12-R]` for a removal), a build issue by the marker on its first line.
- Merged means: the box is ticked, or the item was closed as completed. An item may start once a pull request of each item it depends on has merged. An id in two items is done when it is done in both.
  A box with "not planned" is counted by itself. A pull request belongs to the issue it names with "Part of #", or else to the branch in the roadmap.
- `roadmap.json` is large. Read it with `print-plan.mjs`.
- The progress files name the repository, so they are written outside it.

## Consequences

- The colors and positions are held by nothing but this record.
- `test/audit-tracking-scripts.test.js` covers the audit scripts, apart from the wait after a rate limit and the order of the first write.

## Governs

- `gui/src/styles.css`
- `extension/store-assets/make-promo-tile.py`
- `docs/analysis/salesforce-currency-audit-2026-12/build/`
