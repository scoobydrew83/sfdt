/**
 * Guards for the curated API-version registry that grounds the upgrade
 * advisor. The freshness test is deliberately time-dependent: when Salesforce
 * ships a new GA release, it fails until someone curates the new version's
 * entry — the failing test IS the maintenance reminder (see RELEASING.md).
 */

import { describe, it, expect } from 'vitest';
import { expectedGaApiVersion } from '@sfdt/flow-core';
import { loadRegistry } from '../../src/lib/api-version-advisor.js';

const registry = await loadRegistry();

describe('api-version-registry', () => {
  it('is at least as new as the current GA API version (update it each Salesforce release)', () => {
    const ga = expectedGaApiVersion(new Date());
    expect(
      registry.maxVersion,
      `Registry maxVersion (${registry.maxVersion}) is behind the current GA API version (${ga}). ` +
        'Curate the new release in src/lib/data/api-version-registry.json — facts only from the official release notes.',
    ).toBeGreaterThanOrEqual(ga);
  });

  it('covers every version from 45 to maxVersion with no gaps', () => {
    for (let v = 45; v <= registry.maxVersion; v++) {
      expect(registry.versions[String(v)], `missing registry entry for v${v}`).toBeTruthy();
    }
  });

  it('every entry has the full shape (release, per-family changes/breaking, featuresUnlocked, sources)', () => {
    for (const [v, entry] of Object.entries(registry.versions)) {
      expect(entry.release, `v${v}.release`).toMatch(/^(Spring|Summer|Winter) '\d\d$/);
      for (const family of ['apex', 'flow', 'lwc']) {
        expect(Array.isArray(entry[family]?.changes), `v${v}.${family}.changes`).toBe(true);
        expect(Array.isArray(entry[family]?.breaking), `v${v}.${family}.breaking`).toBe(true);
      }
      expect(Array.isArray(entry.featuresUnlocked), `v${v}.featuresUnlocked`).toBe(true);
      expect(entry.sources?.length, `v${v}.sources must cite at least one source`).toBeGreaterThan(0);
    }
  });

  it('release names follow the 3-per-year cadence (v45 = Spring \'19)', () => {
    // Deterministic mapping: Spring/Summer/Winter cycle, year advances after Summer.
    const SEASONS = ['Spring', 'Summer', 'Winter'];
    for (const [v, entry] of Object.entries(registry.versions)) {
      const n = Number(v) - 45; // v45 = Spring '19
      const season = SEASONS[n % 3];
      const year = 19 + Math.floor((n + 1) / 3);
      expect(entry.release, `v${v}`).toBe(`${season} '${year}`);
    }
  });
});

describe('api-version-registry v68 (Winter \'27)', () => {
  it('U101: the v68 Flow and LWC lists are filled from Salesforce sources', () => {
    const v68 = registry.versions['68'];
    expect(v68.flow.changes.length, 'v68.flow.changes').toBeGreaterThan(0);
    expect(v68.lwc.changes.length, 'v68.lwc.changes').toBeGreaterThan(0);
    // The facts are cited: the Flow metadata reference and the LWC release coverage.
    expect(v68.sources.some((s) => s.includes('api_meta'))).toBe(true);
    expect(v68.sources.some((s) => s.includes('winter-27'))).toBe(true);
  });
});

describe('api-version-registry maturity labels', () => {
  const LABEL_RE = /\b(beta|developer preview|pilot)\b/i;
  const labelled = () =>
    Object.entries(registry.versions).flatMap(([v, e]) =>
      [...['apex', 'flow', 'lwc'].flatMap((f) => [...e[f].changes, ...e[f].breaking]), ...e.featuresUnlocked]
        .filter((s) => LABEL_RE.test(s))
        .map((text) => ({ version: v, text })),
    );

  it('U103: every Beta, developer-preview and pilot label has a dated check against a source', () => {
    const checks = registry.labelChecks ?? [];
    for (const { version, text } of labelled()) {
      const check = checks.find((c) => c.version === version && text.includes(c.match));
      expect(check, `v${version}: no labelChecks entry covers "${text.slice(0, 80)}…"`).toBeTruthy();
      expect(check.status, `v${version} ${check.match}`).toMatch(/\S/);
      expect(check.checked, `v${version} ${check.match}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(check.against, `v${version} ${check.match}`).toMatch(/\S/);
    }
  });

  it('U103: the labels were re-checked for the newest release in the registry (each release, with the release checklist)', () => {
    expect(
      registry.labelsCheckedThrough,
      `labelsCheckedThrough (${registry.labelsCheckedThrough}) is behind maxVersion (${registry.maxVersion}): ` +
        're-check every Beta and preview label in labelChecks, then raise it.',
    ).toBeGreaterThanOrEqual(registry.maxVersion);
  });

  it('U103: the API 67 trigger entry says trigger bodies run in user mode from 67.0, as a live API 68.0 org showed', () => {
    const v67 = registry.versions['67'];
    expect(v67.sources.some((s) => s.includes('versioned_behavior_changes'))).toBe(true);
    const trigger = v67.apex.breaking.find((s) => /trigger/i.test(s));
    expect(trigger).toBeTruthy();
    // Live check (2026-12-21): a trigger saved at 67.0 counted 2 rows where
    // WITH SYSTEM_MODE counted 4 and could not read a field the user had no
    // access to; the same trigger at 66.0 ran in system mode.
    expect(trigger).not.toMatch(/always run in system mode/i);
    expect(trigger).not.toMatch(/at every apiVersion/i);
    expect(trigger).toMatch(/trigger[^.]*67[^.]*user mode/i);
    expect(trigger).toMatch(/WITH SYSTEM_MODE/);
    expect(trigger).toMatch(/confirmed in a live API 68\.0 org on 2026-12-21/i);
    // The source that claimed the opposite is no longer cited for this entry.
    expect(v67.sources.some((s) => s.includes('architect-highlights'))).toBe(false);
  });

  it('U103: the API 67 trigger entry claims only SOQL in a trigger body was confirmed live, not DML', () => {
    const trigger = registry.versions['67'].apex.breaking.find((s) => /trigger/i.test(s));
    // The live org showed SOQL in a trigger body; DML and Database methods in a
    // trigger body were not observed, only in classes.
    const confirmed = trigger.split(/\.\s+/).find((s) => /Confirmed in a live/i.test(s));
    expect(confirmed).toBeTruthy();
    expect(confirmed).toMatch(/SOQL/);
    expect(confirmed).not.toMatch(/DML|Database methods/i);
    expect(trigger).toMatch(/DML and Database methods in a trigger body were not observed/i);
  });

  it("U103: the API 67 sharing entry says a class with no keyword took its caller's mode before 67.0, not 'without sharing'", () => {
    const sharing = registry.versions['67'].apex.breaking.find((s) => /WITHOUT an explicit sharing declaration/i.test(s));
    expect(sharing).toBeTruthy();
    expect(sharing).not.toMatch(/previously without sharing/i);
    expect(sharing).toMatch(/caller/i);
  });
});
