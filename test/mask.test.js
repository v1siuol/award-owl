import assert from 'node:assert/strict';
import { test } from 'node:test';

import { creditAmount } from '../src/lib/awards.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { maskMoney, maskRecords, maskText } from '../src/lib/mask.js';

test('capture text: money, member numbers and balance lines are masked, dates are not', () => {
  assert.equal(maskText('读到积分余额 87,250'), '读到积分余额 •••');
  assert.equal(maskText('积分 +1,000（381 → 1,381）'), '积分 +•••（••• → •••）');
  assert.equal(maskText('Chase Ultimate Rewards：尾号 02468 积分 +1,000（381 → 1,381） · 尾号 0075 读到积分余额 250'),
    'Chase Ultimate Rewards：尾号 ••••• 积分 +•••（••• → •••） · 尾号 ••••• 读到积分余额 •••');
  assert.equal(maskText('Bilt Cash $212.40 → $12.40'), 'Bilt Cash $••• → $•••');
  assert.equal(maskText('新增 TravelBank $22.45（2027-03-11 到期）'), '新增 TravelBank $•••（2027-03-11 到期）');
  assert.equal(maskText('尾号 23456 会籍 Premier Gold'), '尾号 ••••• 会籍 Premier Gold');
  assert.equal(maskText('积分到期日 2028-10-14（推算）'), '积分到期日 2028-10-14（推算）', 'a date stays');
  assert.equal(maskText('2026 年房晚 12'), '2026 年房晚 12', 'tier progress stays');
  assert.equal(maskText('合格消费 $1,210.72 → $1,500.00'), '合格消费 $••• → $•••');
  assert.equal(maskText('新增 Category 1-4 Free Night Award（2026-12-10 到期）'), '新增 Category 1-4 Free Night Award（2026-12-10 到期）');
  assert.equal(maskText('PlusPoints 40 → 80'), 'PlusPoints ••• → •••');
  assert.equal(maskText('PQP 5,309'), 'PQP 5,309', 'tier progress stays, as on the card');
  assert.equal(maskText('新增 PlusPoints 40 点（2027-01-31 到期）'), '新增 PlusPoints ••• 点（2027-01-31 到期）', 'a batch of points is a balance');
  assert.equal(maskText('新增 United Club 单次通行证 1 张（2026-11-30 到期）'), '新增 United Club 单次通行证 1 张（2026-11-30 到期）', 'a count of passes stays');
  assert.equal(maskText('MQD $4,000 → $4,299.5'), 'MQD $••• → $•••', 'MQD are dollars');
  assert.equal(maskMoney('CA$125.50'), 'CA$•••');
});

test('masked exports retain the Hilton room counts and omit eligible spend', () => {
  const records = { hilton: { program: 'hilton', programName: 'Hilton Honors', accountKey: 'hilton:1234',
    account: { memberLast4: '1234' }, tierProgress: { year: 2026, nights: 9, stays: 3, eligibleSpend: 1210.72 } } };
  assert.match(toCSV(records, '2026-11-21'), /9 nights \/ 3 stays \/ \$1,210\.72 eligible spend/);
  const masked = maskRecords(records);
  assert.equal(masked['hilton:*****'].account.memberLast4, undefined);
  assert.match(toCSV(masked, '2026-11-21'), /9 nights \/ 3 stays/);
  assert.doesNotMatch(toCSV(masked, '2026-11-21') + toJSON(masked), /1,210|1210\.72|1234/);
});

test('a masked export has no member numbers, balances or amounts', () => {
  const records = {
    'hyatt:6789A': {
      program: 'hyatt', programName: 'World of Hyatt', accountKey: 'hyatt:6789A',
      account: { memberSuffix: '6789A', tier: 'Discoverist' },
      points: { balance: 1381, lastActivity: '2026-10-14', expiresAt: '2028-10-14', expiresInferred: true },
      awards: [{ id: 'a', type: 'free-night', label: 'Category 1-4 Free Night Award', expiresAt: '2026-12-10' }],
    },
    'united:23456': {
      program: 'united', programName: 'United MileagePlus', accountKey: 'united:23456',
      account: { memberSuffix: '23456', tier: 'Premier Gold' },
      points: { balance: 42750 }, awards: [],
      credits: {
        travelBank: { balance: { amount: 1022.45, currency: 'USD' }, entries: [{ id: 't', type: 'travel-bank', label: 'TravelBank', amount: 22.45, currency: 'USD', expiresAt: '2026-12-10' }] },
        plusPoints: { balance: 80, entries: [{ id: 'p', type: 'plus-points', label: 'PlusPoints', quantity: 40, expiresAt: '2027-01-31' }] },
      },
      premierProgress: { pqp: 5309, pqf: 8, year: 2026 },
    },
    'united:9999': { program: 'united', programName: 'United MileagePlus', accountKey: 'united:9999', account: { memberSuffix: '9999' }, points: { balance: 1 }, awards: [] },
  };
  const masked = maskRecords(records);
  assert.deepEqual(Object.keys(masked), ['hyatt:*****', 'united:*****', 'united:*****-2']);
  const text = JSON.stringify(masked) + toCSV(masked, '2026-11-21') + toJSON(masked);
  assert.doesNotMatch(text, /6789A|23456|9999|1381|1,381|42750|42,750|1,022|22\.45/);
  assert.match(toCSV(masked, '2026-11-21'), /TravelBank 总余额 \$•••/);
  assert.equal(masked['united:*****'].credits.plusPoints.entries[0].quantity, null, 'a batch of PlusPoints is a balance');
  assert.match(toCSV(masked, '2026-11-21'), /PlusPoints ••• 点/);
  assert.equal(masked['united:*****'].premierProgress.pqp, 5309, 'tier progress is kept');
  assert.equal(masked['hyatt:*****'].points.expiresAt, '2028-10-14', 'dates are kept');
  assert.equal(records['hyatt:6789A'].account.memberSuffix, '6789A', 'the stored records are untouched');
  assert.equal(creditAmount({ amount: null, currency: 'USD' }), '$•••', 'never shown as $0.00');
});
