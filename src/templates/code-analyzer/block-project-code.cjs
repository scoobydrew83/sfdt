const Module = require('node:module');
const path = require('node:path');

process.env.BROWSERSLIST = 'defaults';

const installed = `${path.sep}node_modules${path.sep}`;
const analyzerFolders = Object.keys(Module._cache)
  .filter((file) => file.includes(`${installed}@salesforce${path.sep}`))
  .map((file) => file.slice(0, file.indexOf(installed) + installed.length));
const trustedFolders = [...new Set([__dirname + path.sep, ...analyzerFolders])];

const resolveFilename = Module._resolveFilename;

// GUARD(test: test/lib/code-analyzer-config.test.js::no code of the project is loaded, but a copy of Code Analyzer in the project works): rules and parsers of Code Analyzer load packages from the project
Module._resolveFilename = function (request, ...rest) {
  const file = resolveFilename.call(this, request, ...rest);
  const isCode = path.isAbsolute(file) && path.extname(file) !== '.json';
  if (isCode && !trustedFolders.some((folder) => file.startsWith(folder))) {
    throw Object.assign(new Error(`${request} is not part of Code Analyzer and is not loaded`), { code: 'MODULE_NOT_FOUND' });
  }
  return file;
};
