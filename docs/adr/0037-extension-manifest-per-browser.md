# 0037. One extension manifest, for Chrome

## Status

Accepted. Recorded on 2026-12-24 from comments in the code. Changed on 2026-12-31: the Firefox branch is gone, and the `identity`
permission was added.

## Context

The configuration once made a second manifest for Firefox, with `sidebar_action` in place of `side_panel`. That build was
never published and never tested, and the local bridge accepts requests from `chrome-extension://` origins only, so its bridge
features could not have worked. Keeping the branch promised a browser that nobody supports.

## Decision

- The extension is built for Chrome only. There is one manifest, and it does not depend on the browser. It declares `side_panel`
  and the `sidePanel` permission, which gives no new access to data or hosts. There is no Firefox script, and the bridge keeps
  refusing other origins. Support for another browser is a new decision with its own tests, not a branch in this file.
- The `identity` permission is for the sign-in of ADR 0046 and for nothing else. The manifest has no `oauth2` block and no fixed
  `key`: the app belongs to the org of the user, and its callback URL is read from the installed extension.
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
