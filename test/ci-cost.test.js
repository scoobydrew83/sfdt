import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as yaml from 'js-yaml';

const load = (name) => yaml.load(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));

describe('CI minutes', () => {
  it.each([
    ['ci.yml', ['test', 'gui-build']],
    ['extension.yml', ['build']],
    ['action-selftest.yml', ['selftest']],
  ])('%s skips drafts and cancels only outdated pull request runs', (file, jobs) => {
    const workflow = load(file);
    expect(workflow.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review']);
    for (const job of jobs) expect(workflow.jobs[job].if).toContain('github.event.pull_request.draft != true');
    expect(workflow.concurrency.group).toContain('github.event.pull_request.number || github.run_id');
    expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.event_name == 'pull_request' }}");
  });
});
