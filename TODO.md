# TODO

## 产品和体验

- [x] **换成猫头鹰图标。** 采用 E「暖绒」方案，提供 16、32、48 和 128 px 四个尺寸。
- [x] **会籍等级用不同颜色。** 账户卡片右上角的会籍标签按等级配色（比如 Discoverist / Explorist / Globalist、Silver / Gold / Platinum / Titanium / Ambassador、Premier Silver ~ 1K）。
- [ ] **支持多账户。** 记录按 `计划:会员号尾号` 分开存（不同 Chrome profile 的数据本来就互不相通）。
  - [x] 记下网站当前登录的是哪个账户，卡片据此显示「网站当前登录的是尾号 …」；点它的刷新图标会打开网站，等退出、换成这张卡的账户登录后再读取。
  - [x] Chase：一个 Chase 账号的卡算一组，同样按组判断当前登录的是哪个账号、等切换后再读；不同账号间同尾号的卡各存一条（`chase:0075-2`）。
  - [x] Chase：从列表里消失的卡（销卡、换卡号）标成「已不在列表」，留在原来那组里，不算需要刷新、不当成另一个账号，由用户决定删不删。
  - [x] 不再手动建 profile：所有账户显示在一起，登录哪个账户就自动加哪个（新会员号就是新卡）；主页「＋ 添加账户」和卡片「…」里的「登录另一个账户」先等退出当前账户再读。卡片只由用户自己删（单张、或 Chase 一整组）。
  - [ ] Chase：两个登录的卡尾号有重合、某一边卡很少时，另一个登录会被当成同一个（覆盖余额、错标「已不在列表」）。考虑「两边都过半」才算同一个登录，分不清时当新登录。
  - [x] 刷新状态对所有跟踪的账户都检查：没登录的账户变旧也进「需要刷新」和「该刷新了」，按钮和通知改成切换账户后再抓；定时刷新按当前登录的账户判断。
  - [x] Bilt：从 Account settings › Personal information 读 Member ID（只存后 5 位），按它区分账户；读不到时不保存。
    - [ ] 用后台定时刷新核对 Personal information 在后台标签页里能显示 Member ID。
- [ ] **支持中英文。** 弹窗、通知、导出里的文字现在都写死成中文。
- [x] **支持浅色 / 深色主题手动切换。** 设置里的「外观」：跟随系统 / 浅色 / 深色。
- [x] **支持拖拽调整账户顺序。** 拖卡片标题左边的「⠿」，或聚焦它按上下方向键。
- [ ] **界面优化。** 字体加粗和行距有问题，字也太多了：精简说明文字，统一字重和行高。

## 质量和安全

- [ ] **回归测试。** 把各计划的真实页面结构保存成写死的测试网页，填入 mock 数据（不含真实个人信息），每次改解析器都跑一遍。
- [ ] **代码审计：安全和边界情况。** 重点看授权（host 权限的申请和收回）、点击操作（自动点「Show more」「Awards」等按钮时会不会点错）、注入页面的函数、存储和导出。
- [x] **敏感数据打码。** 顶部的眼睛图标：会员号、余额、金额在弹窗、抓取结果和导出里都打码。
- [ ] **免责声明。** 在 README（以及弹窗或设置页）里写明：仅供学习研究；插件读取的是你自己已登录的页面，但无法保证不会触发网站风控或导致账号被封。

## 支持更多计划

目前支持 World of Hyatt、Marriott Bonvoy、Hilton Honors、IHG One Rewards、United MileagePlus、Delta SkyMiles、American Airlines AAdvantage、Alaska Airlines Atmos Rewards、Bilt Rewards 和 Chase Ultimate Rewards。新计划在 `src/lib/programs.js` 里加一项，再写一个解析器。

### 银行
- [x] Chase Ultimate Rewards（按卡记录可用积分）
  - [x] Sapphire Preferred 的 Chase Travel 酒店额度（chase.com 权益页）。
    - [ ] 对照还没用完的额度核对详情页的写法（目前只见过 Redeemed 的）。
  - [ ] 用多卡账户首次登录后停留的 `/account-selector` 核对页面结构。
- [x] Amex（Benefits 页的每月额度）
  - [ ] 多张 Amex 卡：一次刷新读完所有卡（现在只读卡片选择器里选中的那张）。
    已查（2026-11，只有一张卡的账户）：Amex 各页面接受 `?account_key=`（32 位，导航链接里只有当前卡的），选中的卡记在服务器会话里（UpdateUserSession）；切换器每个选项是 `[role=option]`，id 为 `combo-<产品 id>`，不是 account_key。要有两张卡的账户才能确认怎么拿到其他卡的 account_key、用网址切卡是否可行。
  - [ ] 每月额度到月底还没用完时提醒。
- [ ] Capital One
- [x] Bilt（积分 + Bilt Cash）
  - [ ] Bilt Cash 分批到期日：网页上没有明细（App 的 Wallet 里有），找到后接入到期提醒。

### 航司
- [x] Alaska Airlines
  - [ ] 对照有余额及持券账户核对 Wallet 明细。
- [x] American Airlines
  - [ ] 对照持券账户核对 Trip Credit 和 Flight Credit 的字段。
- [x] Delta Air Lines
  - [ ] 对照持券账户核对 Companion Certificate 与 eCredit 的字段。
- [ ] LifeMiles
- [x] United Airlines

### 酒店
- [x] IHG One Rewards
- [x] World of Hyatt
- [x] Hilton Honors
  - [ ] 对照持券账户核对奖励面板。
- [x] Marriott Bonvoy

## 待确认

- [x] Hyatt：只用免房券（Account Activity 里显示 "Night Redeemed"）算不算账户活动？
  **不算。** 2026 年 11 月查的 World of Hyatt Terms & Conditions（https://www.hyatt.com/help/terms/world-of-hyatt ，"Loss of Points" 下的 "(a) Inactivity"，2027-01-01 起生效的新版条款写法一样）列出了算活动的 7 种情况：
  1. 获得积分
  2. 在合作伙伴那里为 Hyatt 入住拿到积分
  3. 用积分兑换（订了的房要真住；取消或 no-show 不算）
  4. 转赠奖励（gifting a Program award）
  5. 把积分转到合作伙伴
  6. 购买或转赠积分
  7. 账户绑定了有效的 Hyatt 联名信用卡

  兑换免房券不在里面，插件现在的处理是对的。

## 由此引出

- [ ] **联名卡（第 7 条）**：持有有效的 Hyatt 联名卡时，积分根本不会因为不活跃而过期，插件现在仍会按活动记录推算并提醒。考虑在设置里加「我有 World of Hyatt 联名卡」，打开后不推算、不提醒积分过期。
- [ ] **转赠奖励（第 4 条）**：也算活动，但不动积分。要等真实页面上看到转赠记录长什么样，再决定怎么认。
