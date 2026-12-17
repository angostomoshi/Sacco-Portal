export function buildMemberSummaryCsv(data) {
  const cell = value => `"${String(value ?? '').replace(/^[\s]*[=+@-]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [
    ['SACCO member register summary'], ['As of', data.asOf || 'Not recorded'], [],
    ['Account group', 'Portal registered', 'Not registered', 'Total'],
    ['Open accounts', data.open_registered, data.open_not_registered, data.open_accounts],
    ['Closed accounts', data.closed_registered, data.closed_not_registered, data.closed_accounts],
    ['Status unconfirmed', data.unconfirmed_registered, data.unconfirmed_not_registered, data.status_unconfirmed],
    ['All accounts', Number(data.open_registered) + Number(data.closed_registered) + Number(data.unconfirmed_registered), Number(data.open_not_registered) + Number(data.closed_not_registered) + Number(data.unconfirmed_not_registered), data.total_accounts],
    [], ['Open accounts needing contact review', 'Accounts'],
    ['Missing email', data.open_missing_email], ['Missing mobile number', data.open_missing_mobile], ['Missing both', data.open_missing_both],
    ['Note', 'Contact gaps can overlap.'],
  ];
  return rows.map(row => row.map(cell).join(',')).join('\r\n');
}
