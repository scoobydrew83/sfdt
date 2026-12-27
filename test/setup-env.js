// GUARD(test: test/setup-files.test.js::removes the telemetry path of the machine before any test runs): test runs would add rows to the tracked telemetry file

delete process.env.SFDT_HARNESS_TELEMETRY;
