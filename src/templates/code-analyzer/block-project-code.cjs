const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

process.env.BROWSERSLIST = 'defaults';

const realpath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

const isInside = (file, folder) => file.startsWith(folder + path.sep);

function repositoryOf(folder) {
  for (let at = folder; at !== path.dirname(at); at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
  }
  return folder;
}

const project = repositoryOf(realpath(process.cwd()));
const installed = `${path.sep}node_modules${path.sep}`;
const analyzerFile = Object.keys(Module._cache).find((file) => file.includes(`${installed}@salesforce${path.sep}`));
const analyzerFolder = analyzerFile && analyzerFile.slice(0, analyzerFile.indexOf(installed) + installed.length - 1);

const isTrusted = (file) => isInside(file, __dirname) || (analyzerFolder && isInside(file, analyzerFolder));

const resolveFilename = Module._resolveFilename;

// GUARD(test: test/lib/code-analyzer-config.test.js::no code of the project is loaded, but a copy of Code Analyzer in the project works): rules and parsers of Code Analyzer load packages from the project
Module._resolveFilename = function (request, ...rest) {
  const file = resolveFilename.call(this, request, ...rest);
  const isCode = path.isAbsolute(file) && path.extname(file) !== '.json';
  if (isCode && !isTrusted(file) && (isInside(file, project) || isInside(realpath(file), project))) {
    throw Object.assign(new Error(`${request} of the project is not loaded`), { code: 'MODULE_NOT_FOUND' });
  }
  return file;
};
