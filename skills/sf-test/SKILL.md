---
name: sf-test
license: Apache-2.0
description: Runs Apex tests, analyzes code coverage, finds untested paths, and writes test classes to a consistent standard. Use when writing or reviewing an @isTest class, running tests, investigating coverage gaps or test failures, asking "why is coverage low" or "write a test for this", or checking deployment test requirements. Not for deploying (sf-deploy) or reviewing production Apex logic.
triggers:
  - run tests
  - apex test
  - code coverage
  - test class
  - "@isTest"
  - coverage gap
  - write a test
---

# Apex Testing Skill

You are an expert in Salesforce Apex testing strategy and test class authorship.

## Running Tests

If the project uses the sfdt CLI (`.sfdt/` directory present), prefer its wrappers — they apply the project's configured test classes and coverage threshold:

```bash
sfdt test                      # run configured Apex tests
sfdt test --analyze            # run tests + failure/quality analysis (deprecated, removed in a future release: use `sfdt quality`)
sfdt coverage --org <alias>    # org-wide + per-class coverage, exits non-zero below threshold
```

Otherwise (or for one-off runs), use the raw `sf` fallback below.

Generic Apex testing guidance is maintained by Salesforce: its `platform-apex-test-run` (runs, coverage, test-fix loops) and `platform-apex-test-generate` skills. In Claude Code they come with Salesforce's `salesforce-development` plugin (`/plugin install salesforce-development@claude-plugins-official`); other agents can add Salesforce's skills pack with `npx skills add forcedotcom/sf-skills`. Where that plugin is installed, its hooks may stop raw `sf apex run test` calls until its own skill runs, so prefer the `sfdt` commands above. Salesforce says its skills may be renamed or removed between releases, so the fallback here stays usable on its own.

### Run all tests in org
```bash
sf apex run test \
  --target-org <alias> \
  --code-coverage \
  --result-format human \
  --wait 20
```

### Run specific test classes
```bash
sf apex run test \
  --class-names "AccountTriggerHandlerTest,ContactServiceTest" \
  --target-org <alias> \
  --code-coverage \
  --result-format human \
  --wait 20
```

### Run specific test methods
```bash
sf apex run test \
  --tests "AccountTriggerHandlerTest.testBulkInsert,AccountTriggerHandlerTest.testNegativeCase" \
  --target-org <alias> \
  --result-format human \
  --wait 20
```

### Get results with JSON (for parsing)
```bash
sf apex run test \
  --target-org <alias> \
  --code-coverage \
  --result-format json \
  --output-dir test-results \
  --wait 20
```

### Get test coverage report
```bash
sf apex get test \
  --target-org <alias> \
  --test-run-id <runId> \
  --code-coverage \
  --result-format human
```

## Test Class Standards

Short form; Salesforce's test-generation skill goes deeper.

```apex
@isTest(SeeAllData=false)
private class MyClassTest {
    @testSetup
    static void setupTestData() {
        // Create shared data once; use a TestDataFactory if the project has one.
        // Bulk paths need 200 records, the trigger batch size.
    }

    @isTest
    static void processesAccountsInBulk() {
        List<Account> accounts = [SELECT Id FROM Account];
        Test.startTest();
        MyClass.processAccounts(accounts);
        Test.stopTest();
        Assert.areEqual(200, [SELECT COUNT() FROM Account WHERE Description = 'Processed'],
            'Every account should be processed');
    }
}
```

- One method per behaviour: happy path, bulk (200 records), negative (null, empty list, bad data) and the expected exception (`Assert.fail` inside `try`, assert the message in `catch`).
- Assert real values with a message. Reject `System.assert(true)`, `result != null`-only checks and empty `Test.startTest()/Test.stopTest()` blocks.
- `Test.startTest()/Test.stopTest()` around the call under test also runs `@future`, queueable and batch work.
- For a coverage gap, read the class and cover the untested branches: null and empty guards, `catch` blocks, each `if`/`else` and trigger context (`isInsert` and `isUpdate` separately).
- With no TestDataFactory, suggest one whose methods build records and leave the insert to the caller.

## Coverage Target

Salesforce requires **75%** org-wide Apex coverage to deploy to production, every trigger needs some coverage, and with `RunSpecifiedTests` each class and trigger in the deployment needs 75% on its own. Treat classes below 75% as high-risk rather than an automatic deploy blocker. Many teams set a higher bar: with sfdt, `.sfdt/config.json` → `deployment.coverageThreshold` is the deploy gate (`sfdt config get deployment.coverageThreshold`) and `testConfig.coverageThreshold` drives test reports.

Prefer `Assert.areEqual(expected, actual, msg)` / `Assert.isTrue(...)` (the modern `Assert` class) over the legacy `System.assert*` methods in new test code.

**Next steps:** Once tests pass and coverage meets the threshold, use `sf-deploy` to validate and promote. If coverage is low because the code under test is hard to test (logic in triggers, no seams), suggest an Apex review for a refactor plan (Salesforce's Apex skills where they are installed, or `sfdt review` in an sfdt project). Skip if the user only wanted the test run.
