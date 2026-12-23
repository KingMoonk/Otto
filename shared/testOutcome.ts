/**
 * What a test run showed, read from the result of `run_shell` ("Exit code: 1") or `run_tests`
 * ("Test command: npm test (exit 1)"). `unknown`: it did not finish, or no test ran.
 */
export type TestOutcome = 'passed' | 'failed' | 'unknown';

export function testOutcome(result: string): TestOutcome {
  const code = /^Exit code: (-?\d+)|^Test command: .*\(exit (-?\d+)\)/m.exec(result);
  if (!code) return 'unknown';
  const exit = code[1] ?? code[2];
  // Otto's own codes: could not start, timed out, cancelled.
  if (exit === '124' || exit === '125' || exit === '130') return 'unknown';
  if (exit !== '0') return 'failed';
  // `npm test | tail` ends with the exit code of `tail`.
  if (/^\s*(?:#|ℹ) fail [1-9]|^[\s=]*(?:(?:Tests|Test Files):?\s+)?[1-9]\d* (?:failed|failing)\b|^test result: FAILED|^not ok \d/m.test(result)) return 'failed';
  if (/^\s*(?:#|ℹ) tests 0\b|\bno tests? (?:ran|found|files found)\b|\bThis ran NO tests\b/im.test(result)) return 'unknown';
  return 'passed';
}
