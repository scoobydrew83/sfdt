# Native messaging host installer (deprecated)

The extension reaches the CLI through `sfdt ui` on localhost. The native messaging host, this installer and
`sfdt extension install-host` are deprecated and go away in a future release.

`install-host.js` fills in `host/manifests/com.sfdt.host.<platform>.json` and writes it where each browser looks
for it. Those locations, the installed status and the removal code are in `src/lib/native-host.js`, which stays
when `host/` is removed. Remove an installed host with `sfdt extension uninstall-host`.
