---
name: sf-test
license: Apache-2.0
description: Runs Apex tests, analyzes code coverage, finds untested paths, and writes test classes to a consistent standard. Use when writing or reviewing an @isTest class, running tests, investigating coverage gaps or test failures, asking "why is coverage low" or "write a test for this", or checking deployment test requirements. Not for deploying (sf-deploy) or reviewing production Apex logic (sf-apex-review).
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

Otherwise (or for one-off runs), use the raw `sf` commands below.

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

### Required Structure
```apex
@isTest(SeeAllData=false)
private class MyClassTest {

    @testSetup
    static void setupTestData() {
        // Create ALL shared test data here once
        // Use TestDataFactory if available
        List<Account> accounts = new List<Account>();
        for(Integer i = 0; i < 200; i++) {
            accounts.add(new Account(Name = 'Test Account ' + i));
        }
        insert accounts;
    }

    @isTest
    static void testHappyPath() {
        // Arrange
        List<Account> accounts = [SELECT Id FROM Account LIMIT 200];

        // Act
        Test.startTest();
        MyClass.processAccounts(accounts);
        Test.stopTest();

        // Assert — meaningful, not System.assert(true)
        List<Account> updated = [SELECT Id, Description FROM Account WHERE Id IN :accounts];
        Assert.areEqual('Processed', updated[0].Description,
            'Account description should be set to Processed');
    }

    @isTest
    static void testBulkScenario() {
        // Must test 200 records — the governor limit batch size
        List<Account> accounts = [SELECT Id FROM Account]; // 200 from @testSetup
        Assert.areEqual(200, accounts.size(), 'Should have 200 test accounts');

        Test.startTest();
        MyClass.processAccounts(accounts);
        Test.stopTest();

        // Assert bulk results
    }

    @isTest
    static void testNegativeCase() {
        // Test null input, empty list, bad data
        Test.startTest();
        MyClass.processAccounts(null);
        MyClass.processAccounts(new List<Account>());
        Test.stopTest();
        // No exception thrown = pass, or assert the specific exception:
        // try { MyClass.doThing(bad); Assert.fail('Expected MyException'); }
        // catch (MyException e) { Assert.isTrue(e.getMessage().contains('expected text')); }
    }

    @isTest
    static void testExceptionHandling() {
        // Force an error scenario and verify graceful handling
    }
}
```

## Coverage Analysis Workflow

When asked to analyze coverage:

1. Run tests with `--code-coverage` flag
2. Identify classes below the project's coverage threshold (see below)
3. For each low-coverage class, read the class and identify uncovered branches:
   - Null checks
   - Empty collection guards
   - Exception catch blocks
   - Conditional branches (if/else)
   - Negative number handling
4. Generate targeted test methods for each gap

## Common Coverage Gaps to Check

- `if(Trigger.isInsert)` — test insert AND update separately
- `catch(Exception e)` blocks — force the exception condition
- `if(records.isEmpty()) return;` — test with empty list
- Helper/utility methods called only from one path
- `@future` methods (need `Test.startTest()/stopTest()` to execute)
- Batch execute/finish methods

## Anti-Patterns to Reject

```apex
// NEVER do these:
System.assert(true);                     // Meaningless assertion
System.assert(result != null);           // Too weak — verify actual value
insert [SELECT Id FROM Account];         // Don't reinsert queried records
Test.startTest(); /* nothing */ Test.stopTest(); // Empty async block
```

## Test Data Factory Pattern

If no TestDataFactory exists, recommend creating one:
```apex
@isTest
public class TestDataFactory {
    public static List<Account> createAccounts(Integer count) {
        List<Account> accts = new List<Account>();
        for(Integer i = 0; i < count; i++) {
            accts.add(new Account(
                Name = 'Test Account ' + i,
                Phone = '555-000-' + String.valueOf(i).leftPad(4, '0')
            ));
        }
        return accts; // caller does the insert
    }

    public static List<Contact> createContacts(Integer count, Id accountId) {
        List<Contact> contacts = new List<Contact>();
        for(Integer i = 0; i < count; i++) {
            contacts.add(new Contact(
                FirstName = 'Test',
                LastName = 'Contact ' + i,
                AccountId = accountId,
                Email = 'test' + i + '@example.com'
            ));
        }
        return contacts;
    }
}
```

## Coverage Target

Salesforce requires **75%** org-wide Apex coverage to deploy to production, every trigger needs some coverage, and with `RunSpecifiedTests` each class and trigger in the deployment needs 75% on its own. Treat classes below 75% as high-risk rather than an automatic deploy blocker. Many teams set a higher bar: with sfdt, `.sfdt/config.json` → `deployment.coverageThreshold` is the deploy gate (`sfdt config get deployment.coverageThreshold`) and `testConfig.coverageThreshold` drives test reports.

Prefer `Assert.areEqual(expected, actual, msg)` / `Assert.isTrue(...)` (the modern `Assert` class) over the legacy `System.assert*` methods in new test code.

**Next steps:** Once tests pass and coverage meets the threshold, use `sf-deploy` to validate and promote. If coverage is low because the code under test is hard to test (logic in triggers, no seams), suggest `sf-apex-review` for a refactor plan. Skip if the user only wanted the test run.
