// The quickstart page's three command blocks. scripts/real-output.mjs runs exactly these.
export const quickstart = {
  init: 'cd "$(mktemp -d /tmp/dowel-quickstart.XXXXXX)"\ngit init -q\ndowel init',
  pin: `cat > refund.test.cjs <<'JS'
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('totals two refunds in cents', () => {
  assert.equal(125 + 75, 200);
});
JS

cat > .context/config.yaml <<'YAML'
guard:
  test_count_command: >-
    bash -o pipefail -c 'node --test --test-reporter=tap refund.test.cjs | grep -E "^# (pass|fail|skipped) "'
YAML

dowel guard`,
  skip: `sed 's/^test(/test.skip(/' refund.test.cjs > skipped.cjs
mv skipped.cjs refund.test.cjs
printf '{}\\n' | dowel hook stop
printf 'Exit code: %s\\n' "$?"`,
};

