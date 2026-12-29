const Module = require('node:module');

const resolveFilename = Module._resolveFilename;

// GUARD(test: test/lib/code-analyzer-config.test.js::the import rules use the resolver of Code Analyzer, not one of the project): the import rules load eslint-import-resolver-node from the project first
Module._resolveFilename = function (request, parent, ...rest) {
  const isLoadedModule = parent && Module._cache[parent.filename] === parent;
  if (request.startsWith('eslint-import-resolver-') && !isLoadedModule) {
    throw Object.assign(new Error(`${request} of the project is not loaded`), { code: 'MODULE_NOT_FOUND' });
  }
  return resolveFilename.call(this, request, parent, ...rest);
};
