require('./block-project-code.cjs');

// GUARD(test: test/lib/code-analyzer-config.test.js::a comment in a scanned file cannot turn on a rule that reads the ESLint config of the project): import/no-unused-modules runs .eslintrc.js of the project
module.exports = { noInlineConfig: true, settings: { react: { version: '999.999.999' }, jest: { version: 29 } } };
