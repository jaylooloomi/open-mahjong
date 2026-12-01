export function passesPracticeAutomationGate(report) {
  return report?.version === 1 && ['P3-01', 'P3-02', 'P3-03', 'P3-04', 'P3-05', 'P3-06']
    .every(check => report.checks?.[check]?.status === 'passed');
}
