import { buildMemberSummaryCsv } from './adminReportExport';

test('summary export retains separate registration and contact-review counts', () => {
  const csv = buildMemberSummaryCsv({ asOf: '2026-12-15', open_registered: 2, open_not_registered: 3, open_accounts: 5, closed_registered: 1, closed_not_registered: 2, closed_accounts: 3, unconfirmed_registered: 0, unconfirmed_not_registered: 1, status_unconfirmed: 1, total_accounts: 9, open_missing_email: 2, open_missing_mobile: 1, open_missing_both: 1 });
  expect(csv).toContain('"Open accounts","2","3","5"');
  expect(csv).toContain('"All accounts","3","6","9"');
  expect(csv).toContain('"Missing both","1"');
  expect(csv).toContain('Contact gaps can overlap.');
});
