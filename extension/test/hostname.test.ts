import { describe, it, expect } from 'vitest';
import {
  lightningHostname,
  mySalesforceHostname,
  setupHostname,
  orgDisplayName,
} from '../lib/hostname.js';

describe('extension/lib/hostname', () => {
  describe('setupHostname', () => {
    it('passes through an existing salesforce-setup.com host unchanged', () => {
      expect(setupHostname('myco.my.salesforce-setup.com')).toBe('myco.my.salesforce-setup.com');
    });

    it('builds the setup host from a lightning.force.com source', () => {
      expect(setupHostname('myco.lightning.force.com')).toBe('myco.my.salesforce-setup.com');
    });

    it('builds the setup host from a my.salesforce.com source', () => {
      expect(setupHostname('myco.my.salesforce.com')).toBe('myco.my.salesforce-setup.com');
    });

    it('rebuilds from the first hostname segment only', () => {
      expect(setupHostname('learningtoflow-dev-ed.lightning.force.com')).toBe(
        'learningtoflow-dev-ed.my.salesforce-setup.com',
      );
    });
  });

  describe('lightningHostname', () => {
    it('passes through an existing lightning.force.com host', () => {
      expect(lightningHostname('myco.lightning.force.com')).toBe('myco.lightning.force.com');
    });

    it('builds the lightning host from a my.salesforce.com source', () => {
      expect(lightningHostname('myco.my.salesforce.com')).toBe('myco.lightning.force.com');
    });

    it('preserves the sandbox middle segment when reconstructing', () => {
      expect(lightningHostname('myco.sandbox.my.salesforce.com')).toBe(
        'myco.sandbox.lightning.force.com',
      );
    });

    it('preserves the develop / scratch / trailblaze middle segments', () => {
      expect(lightningHostname('myco.develop.my.salesforce.com')).toBe(
        'myco.develop.lightning.force.com',
      );
      expect(lightningHostname('myco.scratch.my.salesforce.com')).toBe(
        'myco.scratch.lightning.force.com',
      );
      expect(lightningHostname('myco.trailblaze.my.salesforce.com')).toBe(
        'myco.trailblaze.lightning.force.com',
      );
    });

    it('builds the lightning host for a dev-edition setup source', () => {
      expect(lightningHostname('learningtoflow-dev-ed.my.salesforce-setup.com')).toBe(
        'learningtoflow-dev-ed.lightning.force.com',
      );
    });
  });

  describe('mySalesforceHostname', () => {
    it('passes through an existing my.salesforce.com host', () => {
      expect(mySalesforceHostname('myco.my.salesforce.com')).toBe('myco.my.salesforce.com');
    });

    it('builds from a lightning.force.com source', () => {
      expect(mySalesforceHostname('myco.lightning.force.com')).toBe('myco.my.salesforce.com');
    });

    it('builds from a salesforce-setup.com source', () => {
      expect(mySalesforceHostname('myco.my.salesforce-setup.com')).toBe('myco.my.salesforce.com');
    });

    it('returns null for an unrecognised host', () => {
      expect(mySalesforceHostname('example.com')).toBeNull();
    });

    describe('gov-cloud (.mil)', () => {
      it('passes through an existing my.salesforce.mil host', () => {
        expect(mySalesforceHostname('gov.my.salesforce.mil')).toBe('gov.my.salesforce.mil');
      });
      it('builds from a lightning.force.mil source', () => {
        expect(mySalesforceHostname('gov.lightning.force.mil')).toBe('gov.my.salesforce.mil');
      });
      it('builds from a salesforce-setup.mil source', () => {
        expect(mySalesforceHostname('gov.my.salesforce-setup.mil')).toBe('gov.my.salesforce.mil');
      });
      it('preserves the sandbox middle segment', () => {
        expect(mySalesforceHostname('gov.sandbox.lightning.force.mil')).toBe(
          'gov.sandbox.my.salesforce.mil',
        );
      });
      it('rebuilds Lightning + Setup hosts symmetrically', () => {
        expect(lightningHostname('gov.my.salesforce.mil')).toBe('gov.lightning.force.mil');
        expect(setupHostname('gov.lightning.force.mil')).toBe('gov.my.salesforce-setup.mil');
      });
    });

    describe('China (.sfcrmapps.cn)', () => {
      it('passes through an existing my.sfcrmapps.cn host', () => {
        expect(mySalesforceHostname('cn.my.sfcrmapps.cn')).toBe('cn.my.sfcrmapps.cn');
      });
      it('builds from a lightning.sfcrmapps.cn source', () => {
        expect(mySalesforceHostname('cn.lightning.sfcrmapps.cn')).toBe('cn.my.sfcrmapps.cn');
      });
      it('rebuilds the Lightning host symmetrically', () => {
        expect(lightningHostname('cn.my.sfcrmapps.cn')).toBe('cn.lightning.sfcrmapps.cn');
      });
    });

    describe('Defender .mcas.ms proxy', () => {
      it('returns null (no canonical API host — the proxy origin is used)', () => {
        expect(mySalesforceHostname('acme-my-salesforce-com.us.mcas.ms')).toBeNull();
      });
    });

    it('preserves the develop/sandbox/scratch/trailblaze middle segment', () => {
      expect(mySalesforceHostname('myorg.develop.lightning.force.com')).toBe(
        'myorg.develop.my.salesforce.com',
      );
      expect(mySalesforceHostname('myorg.sandbox.lightning.force.com')).toBe(
        'myorg.sandbox.my.salesforce.com',
      );
      expect(mySalesforceHostname('myorg.scratch.lightning.force.com')).toBe(
        'myorg.scratch.my.salesforce.com',
      );
      expect(mySalesforceHostname('myorg.trailblaze.my.salesforce-setup.com')).toBe(
        'myorg.trailblaze.my.salesforce.com',
      );
    });
  });
});

describe('the partition of a My Domain host', () => {
  const PARTITIONS = ['demo', 'develop', 'free', 'patch', 'sandbox', 'scratch', 'trailblaze'];

  it.each(PARTITIONS)('U136: the API host of acme.%s.lightning.force.com keeps the partition', (partition) => {
    expect(mySalesforceHostname(`acme.${partition}.lightning.force.com`)).toBe(`acme.${partition}.my.salesforce.com`);
    expect(mySalesforceHostname(`acme.${partition}.my.salesforce-setup.com`)).toBe(
      `acme.${partition}.my.salesforce.com`,
    );
    expect(mySalesforceHostname(`acme.${partition}.lightning.force.com`)).not.toBe('acme.my.salesforce.com');
  });

  it.each(PARTITIONS)('the Setup host of an org in the %s partition keeps the partition', (partition) => {
    const setup = `acme.${partition}.my.salesforce-setup.com`;
    expect(setupHostname(`acme.${partition}.lightning.force.com`)).toBe(setup);
    expect(setupHostname(`acme.${partition}.my.salesforce.com`)).toBe(setup);
    expect(setupHostname(setup)).toBe(setup);
  });

  it('the Setup host of a sandbox has the form Salesforce documents', () => {
    expect(setupHostname('acme--uat.sandbox.lightning.force.com')).toBe('acme--uat.sandbox.my.salesforce-setup.com');
    expect(setupHostname('gov--uat.sandbox.lightning.force.mil')).toBe('gov--uat.sandbox.my.salesforce-setup.mil');
  });

  it.each(PARTITIONS)('U136: the Lightning host of acme.%s.my.salesforce.com keeps the partition', (partition) => {
    expect(lightningHostname(`acme.${partition}.my.salesforce.com`)).toBe(`acme.${partition}.lightning.force.com`);
  });

  it.each(PARTITIONS)('U136: a production org whose name is "%s" is not given a partition', (partition) => {
    expect(mySalesforceHostname(`${partition}.lightning.force.com`)).toBe(`${partition}.my.salesforce.com`);
  });
});

describe('orgDisplayName', () => {
  it('drops the suffix that every org shares', () => {
    expect(orgDisplayName('wise-goat-4iv2wx-dev-ed.trailblaze.lightning.force.com')).toBe(
      'wise-goat-4iv2wx-dev-ed.trailblaze',
    );
    expect(orgDisplayName('acme.my.salesforce.com')).toBe('acme');
    expect(orgDisplayName('acme.lightning.force.com')).toBe('acme');
  });

  it('keeps the environment segment, which does carry meaning', () => {
    expect(orgDisplayName('acme.sandbox.my.salesforce.com')).toBe('acme.sandbox');
    expect(orgDisplayName('acme.develop.lightning.force.com')).toBe('acme.develop');
  });

  it('handles GovCloud and China hosts', () => {
    expect(orgDisplayName('acme.my.salesforce.mil')).toBe('acme');
    expect(orgDisplayName('acme.lightning.sfcrmapps.cn')).toBe('acme');
  });

  it('prefers the longest matching suffix (no stray `.my` left behind)', () => {
    expect(orgDisplayName('acme.my.salesforce.com')).not.toContain('.my');
  });

  it('is forgiving about scheme, case and trailing path', () => {
    expect(orgDisplayName('https://ACME.my.salesforce.com/lightning/setup')).toBe('acme');
  });

  it('returns the input unchanged when there is nothing to strip', () => {
    expect(orgDisplayName('localhost')).toBe('localhost');
    expect(orgDisplayName('')).toBe('');
  });
});
