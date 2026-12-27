# 0037. One extension manifest, made for each browser

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The extension ships for Chrome and Firefox from one configuration. The two differ in how a docked panel is declared.

## Decision

- The manifest is a function of the browser. Chrome gets `side_panel` and the `sidePanel` permission. Firefox gets `sidebar_action`, which needs
  no permission. Both open the same page, and everything else is identical. The permission gives no new access to data or hosts.
- `openPanelOnActionClick` is not set. The toolbar button opens the action popup, and the panel opens from a button in the popup.
- Keyboard shortcuts are declared in the manifest. The browser registers them, so they work before the content script has
  settled, and a person can change them at `chrome://extensions/shortcuts`.
- Besides the usual Salesforce hosts, the extension may reach the US government cloud (`.my.salesforce.mil`, `.lightning.force.mil`),
  Salesforce in China (`.sfcrmapps.cn`) and sessions behind Microsoft Defender for Cloud Apps (`.mcas.ms`).
- Chunks get no preload hints. They are read from the local disk, so a hint gains nothing, and Chrome cannot match a hint with
  the import that follows. It loads the chunk twice and logs a resource mismatch.
- The tests resolve `@` and `~` as the build does.

## Consequences

- A new host or permission is added on purpose and is recorded here.
- A preload hint is only worth another look if chunks ever come from a network.

## Governs

- `extension/wxt.config.ts`
- `extension/vitest.config.ts`
- `extension/test/extension-config.test.ts`
