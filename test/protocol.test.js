'use strict';

const suites = [
  require('./suites/01-core-protocol.test'),
  require('./suites/02-mirror-and-extscreen.test'),
  require('./suites/03-cloud-apps-and-files.test'),
  require('./suites/04-peripherals-and-desktop.test'),
  require('./suites/05-hardening-and-reviews.test'),
];

async function run() {
  let total = 0;
  for (const suite of suites) {
    for (const [name, fn] of suite.tests) {
      await fn();
      console.log('[PASS] ' + name);
      total += 1;
    }
  }
  console.log(`ALL TESTS PASSED (${total}/${total})`);
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
