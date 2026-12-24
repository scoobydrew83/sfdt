/**
 * Deprecation notices for features that stay working for now. Each notice names
 * the replacement and says the feature goes away in "a future release"; no
 * version is promised until the owner records one. Pure strings: commands
 * print them with `print.warning`, so the JSON envelope on stdout is untouched.
 */

export const DEPRECATION_NOTICES = Object.freeze({
  extensionInstallHost:
    '`sfdt extension install-host` (the Chrome native messaging host) is deprecated and will be removed in a future release. ' +
    'The published extension cannot use the host; only a custom build with the `nativeMessaging` permission can. ' +
    'Run `sfdt ui` in your Salesforce project instead: the extension connects to it over localhost. ' +
    'Remove an installed host with `sfdt extension uninstall-host`.',
});
