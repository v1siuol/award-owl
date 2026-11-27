import assert from 'node:assert/strict';
import { test } from 'node:test';

import { maskMoney, maskText } from '../src/lib/mask.js';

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

