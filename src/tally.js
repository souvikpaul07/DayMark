export function summarizeLeaves(rows, year, allowance) {
  let halves = 0;
  let fullDays = 0;
  let halfDays = 0;
  const monthHalves = Array(12).fill(0);

  for (const row of rows) {
    if (row.portion !== 'full' && row.portion !== 'half') continue;
    const month = Number(String(row.entry_date).slice(5, 7));
    if (month < 1 || month > 12) continue;
    const amount = row.portion === 'half' ? 1 : 2;
    halves += amount;
    monthHalves[month - 1] += amount;
    if (row.portion === 'half') halfDays += 1;
    else fullDays += 1;
  }

  const used = halves / 2;
  const remaining = allowance === null || allowance === undefined
    ? null
    : Math.round((allowance - used) * 100) / 100;

  return {
    year,
    allowance: allowance ?? null,
    used,
    remaining,
    fullDays,
    halfDays,
    months: monthHalves.map((value) => value / 2),
  };
}
