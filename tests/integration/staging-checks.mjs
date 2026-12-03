// Check labels are constants supplied by the harness. Provider exceptions stay private.
export async function checkAll(checks, report = console.log) {
  const failed = [];
  for (const [label, check] of checks) {
    try {
      if (!(await check())) throw new Error();
      report('PASS ' + label);
    } catch {
      failed.push(label);
      report('FAIL ' + label);
    }
  }
  return failed;
}
