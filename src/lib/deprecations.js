/**
 * Deprecation notices for flags that stay working for now. Each notice names
 * the replacement and says the feature goes away in "a future release"; no
 * version is promised until the owner records one. Pure strings: commands
 * print them with `print.warning`, so the JSON envelope on stdout is untouched.
 */

export const DEPRECATION_NOTICES = Object.freeze({
  deployManaged:
    '--managed is deprecated and will be removed in a future release. ' +
    'Use `sfdt deploy` for the standard manifest deploy or `sfdt deploy --smart` for a delta deploy.',
  testLegacy:
    '--legacy is deprecated and will be removed in a future release. ' +
    'Use `sfdt test` (the enhanced runner) instead, and `sfdt coverage` for coverage.',
  testAnalyze:
    '--analyze (the grep-based test analyzer) is deprecated and will be removed in a future release. ' +
    'Use `sfdt quality` for code analysis and `sfdt coverage` for coverage.',
  qualityTests:
    '--tests (the grep-based test analyzer) is deprecated and will be removed in a future release. ' +
    'Use `sfdt quality` for code analysis and `sfdt coverage` for coverage.',
  qualityGenerateStubs:
    '--generate-stubs is deprecated and will be removed in a future release. ' +
    'Use `sf template generate apex class` to create test classes, and `sfdt coverage` to find untested classes.',
  mcpGenerateStubs:
    'The generateStubs input of sfdt_quality is deprecated and will be removed in a future release. ' +
    'Use `sf template generate apex class` to create test classes, and sfdt_coverage to find untested classes.',
});
