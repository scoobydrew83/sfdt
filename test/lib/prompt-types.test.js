import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { globSync } from 'glob';
import inquirer from 'inquirer';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

const promptTypes = globSync('**/*.js', { cwd: SRC }).flatMap((file) => {
  const calls = fs.readFileSync(path.join(SRC, file), 'utf8').split('inquirer.prompt(').slice(1);
  return calls.flatMap((call) => {
    const questions = call.slice(0, call.search(/\]\s*\)/));
    return [...questions.matchAll(/\btype: '([a-z]+)'/g)].map(([, type]) => ({ file, type }));
  });
});

describe('questions asked at the terminal', () => {
  it('finds the questions, the release menus among them', () => {
    expect(promptTypes.filter(({ file }) => file === 'lib/release-prompts.js').length).toBeGreaterThanOrEqual(5);
    expect(new Set(promptTypes.map(({ file }) => file)).size).toBeGreaterThan(5);
  });

  it('every question uses a type the installed inquirer has (#169)', () => {
    const known = Object.keys(inquirer.prompt.prompts);
    expect(promptTypes.filter(({ type }) => !known.includes(type))).toEqual([]);
  });
});
