# AwardOwl

一个只在本地运行的 Chrome 插件。它从已登录的账户页面读取 Hyatt、Marriott、Hilton Honors 和 IHG One Rewards 的会籍、积分和券，United MileagePlus、Delta SkyMiles、American Airlines AAdvantage 和 Alaska Airlines Atmos Rewards 的会籍进度、积分或里程及旅行权益，Bilt Rewards 的积分、等级和 Bilt Cash，Chase Ultimate Rewards 的可用积分，Discover 的季度 5% 返现进度，以及 American Express 卡的权益额度进度（比如 Marriott Bonvoy Brilliant 每月 $25 餐饮额度）。适用的权益快到期时会发出系统通知。

## 工作方式

1. 在 Chrome 登录要同步的账户。
2. 第一次点插件图标会看到「开始使用」：打开要同步的网站，在 Chrome 里登录它们，再点「开始抓取」。默认各项都是关闭的，选择会自动保存；以后在右上角齿轮进入的「设置 › 网站」里改。同步多个项目时，弹窗分别显示进度。后台项目最多 3 个同时读（每个都要加载一整个航空或酒店网站，全部一起开会让浏览器卡一阵），其余排队；Delta、Bilt 和 Chase 的前台读取依次进行。
   关闭网站开关会隐藏该项目的账户卡片和到期条目，并暂停同步和提醒。已抓到的数据保留在本地和导出中，再开启即可恢复显示。
   每个网站各自计时，最多 1 分钟，从轮到它时算起。要在前台读的网站（Delta、Bilt、Chase）轮流读，一个读完、切回你的标签页，下一个才开始。需要重新登录时，弹窗会提供登录按钮。
   抓取完成后，弹窗会突出显示本次积分、到期日、会籍和券的变动。
   抓取期间插件每 20 秒调用一次 Chrome 接口，防止 Chrome 把后台脚本停掉、留下没关的后台标签页；万一还是被停掉，下次启动时会关掉留下的标签页。
3. **Hyatt**：插件在一个不激活的标签页里依次打开 **My Awards**（`/profile/en-US/awards`）、**Account Activity**（`/profile/en-US/account-activity`）和 **Account Overview**（`/profile/en-US/account-overview`），读完自动关闭（如果你恰好切到了这个标签页，就不关）。每个页面上，它往标签页注入 `src/page/read-page.js` 里的函数：
   - 等列表本身渲染出来（券卡片或「没有券」的提示、活动记录卡片），不只是等页头；
   - 在 `<main>` 里找「Show more / View all / Load more」这类按钮，点到不再出现新内容为止（My Awards 最多 8 次，Account Activity 最多 3 次）；
   - 滚到页面底部触发懒加载，再滚回原位置；
   - 取回 `document.body.outerHTML`。
   它不会点带真实链接的 `<a>`，不会点表单提交按钮，也不发任何网络请求。
   Hyatt 页面由 `src/lib/hyatt.js` 解析 HTML（会先去掉 `<script>`、`<template>` 等不可见内容）：
   - 每个 `/profile/...` 页面的页头都有 `data-locator`：`type`（会籍）、`points-balance`、`member-number`、`status`（"Member since …"，不是会籍有效期）。
   - 券读 `description` + `expiration`；找不到这些属性时，改用文字兜底：找 "Expires …" 这类行，往上找券名。My Awards 上写着 "There are no awards currently available" 时，记为没有券，不报警告。
   - 积分过期日只在 Account Activity 页面上推算：每行是一个 `data-js="past-activity-card"`，取标签为 Points、数值不为 0 的最近一行（入住按退房日算），加 24 个月，标注为推算值。只用免房券（"Night Redeemed"）、0 积分的入住不算；其他页面上的日期（比如页头的 "Member since"）一律不算。找不到这种卡片时，改用文字兜底，只认 "500 points"、"Points" 标签后的数字或带正负号的数字。
   - 新抓的 Account Activity 结果总是替换旧的推算值。
   - 今年的房晚和基础积分从 Account Overview 的「YOUR YEAR-TO-DATE PROGRESS」读（两个 `data-locator="pointBox"`："12 Qualifying Nights"、"3,100 Base Points"），下方 Milestone Rewards 里的「20 Nights / or 35,000 Base Points」不算。
   **Marriott**：插件在一个不激活的标签页里打开 **My Account**（`/loyalty/myAccount/default.mi`），等积分卡片出来，点卡片上的 **Awards** 按钮（Marriott 只在点开后才把券列表放进页面），读完把面板关掉、关掉标签页。`src/lib/marriott.js` 解析（2026 年 11 月对照真实页面核对过）：
   - 积分余额在 `.wallet_widget_points-balance-value`；Marriott **直接显示积分过期日**（`.points-subheader`："Expires Nov 12, 2027"），不用推算；旁边提示框里写着最后一次 Qualifying Activity 的日期，也一起存下。
   - 后台页面读不到积分余额时，会尝试从已打开的 Marriott My Account 页面读取余额。
   - 会籍和会员号在页头 `data-testid="membersnapshotribbon-v2"` 里（页面下方的会籍权益介绍里也列着所有会籍名称，不读那里）。
   - 今年的房晚不读页头那个数字（"38" + "Nights This Year"）：它载入后要花几秒从 0 往上跳，后台标签页里基本不动，读到的是半路的数。改读 Nights Detail 面板里的句子（面板关着时也在页面里）："Stay 37 more nights by December 31 to reach Titanium Elite." 或 "Continue as Platinum Elite / Stay 12 more nights by December 31."，用那个等级的门槛减去差的晚数。房晚包括信用卡送的 Elite Night Credits，和 Marriott 页头的数字一致。页面上没有这两句时（比如已经保级的最高等级），不更新房晚。
   - 券在 Awards 面板（`id="gift-cards-modal"`）里，每张一个 `.nights-info`："Free Night Award valued up to 50K pts: …" + "Expires: Jul 12, 2027"。分类记成 "50K" 这样的上限。Nightly Upgrade Award 也会读。
   - 没点开 Awards 面板时（比如手动抓 Marriott 别的页面），只更新积分，券列表保持上次的结果。
   - Awards 面板里还会列着已经过期的券。插件照样存下来（导出里有），但弹窗只显示能用的券，另起一行写「另有 N 张已过期」，一键抓取的结果也只数能用的券。
   插件在后台打开 **Hilton Honors** 的 **My Account**（`/en/hilton-honors/guest/my-account/`），读取 **Total Points**、当前会籍及会员号尾号。在奖励区点 **See all**，等 **Current rewards** 内容出现后读取免房券及到期日，再关掉弹窗。Hilton 的新版账户总览会在没有奖励时省略奖励区，插件等账户总览完整加载后才将这种情况记为空列表。兑换码不会保存或导出。
   - 积分优先采用页面上明确显示的到期日。页面有可确认的合格活动时，按该日期加 24 个月推算。条款列出的合格活动包括符合条件的入住、赚取或购买积分，以及通过 Hilton 的捐赠计划捐赠积分。[Hilton Honors 条款](https://www.hilton.com/en/hilton-honors/terms/)
   插件在后台打开 **IHG One Rewards** 的 **My Account** 和 **Free Nights**，读取积分、会籍、会员号尾号和免房券。券上同时显示预订和住宿截止日时，按较早的日期提醒，悬停可查看两个窗口。券页没读完整时保留原有列表。
   - 精英会籍有效期间积分不过期。Club 会员优先采用网站给出的日期，或根据 **Account Activity** 最近一次已入账的赚分、兑分加 12 个月推算。信用卡免房券兑换不算积分活动。[IHG 会员条款](https://www.ihg.com/content/us/en/customer-care/member-tc)
   **酒店会籍差距**：Hyatt、Marriott、Hilton 和 IHG 的账户卡片把今年的会籍进度放在同一格里：标题右边写资格年度还剩多久（悬停看截止日，12 月 31 日），进度条下面一行写差距（「升 Explorist 还差 18 晚，或 46,900 基础积分」）。进度用进度条画：从 0 画到最高等级，每个等级门槛一个刻度，当前数值写在填充末端上方，已达到的刻度落在填充里；你当前的等级（哪怕数字还没到，比如联名卡送的 Platinum）用主题色的实心块标出；当前等级的下一档用黄色标出。鼠标在门槛数字上停一下（0.35 秒）会显示是哪个等级（「Explorist 30 · 下一档」）；弹窗里的悬停提示都是自己画的，比浏览器自带的快。有几条路能升级就画几张小卡片：并排的卡片是「或」，中间写「or」；同一张卡片里竖着叠的进度条是「且」，中间写「+」。Hyatt 是「房晚」or「基础积分」；United 2026 年是「只看 PQP（6k / 12k / 18k / 28k）」or「PQP（5k / 10k / 15k / 22k）+ PQF（15 / 30 / 45 / 60）」；2027 年起只剩 PQP 一条；Marriott 只有房晚一条，整宽显示。门槛写在 `src/lib/tiers.js`，按 2026 资格年度：Hyatt Discoverist 10 晚或 25,000 基础积分、Explorist 30 / 50,000、Globalist 60 / 100,000；Marriott Silver 10 晚、Gold 25、Platinum 50、Titanium 75、Ambassador 100 晚另加 $23,000 合格消费（页面上没有消费额，只提示）。不显示「保级当前等级还差多少」：联名卡会直接送等级（比如 Marriott Brilliant 送 Platinum Elite，Hyatt 联名卡送 Discoverist），这时房晚不够也不会掉级。已经是最高等级（Globalist、Ambassador）时，显示「保级 Globalist 还差 …」或「已够保级 Globalist」；终身最高等级（Lifetime Globalist）显示「终身 Globalist，无需保级」。
   - Hilton 从账户总览读取房晚、入住次数和美元合格消费。Diamond Reserve 需要 80 晚或 40 次入住，同时也要达到 $18,000 的合格消费。[Hilton 会籍门槛](https://www.hilton.com/en/hilton-honors/member-benefits/)
   - IHG 从 **Earning Summary** 读取会籍资格房晚和合格积分。Silver 只看房晚，从 Gold 开始也可以用合格积分达标。[IHG 会籍门槛](https://www.ihg.com/onerewards/content/us/en/tier-benefits)
   **United**：插件读取 My United 总览的可兑换里程余额和可见的 MileagePlus 会籍。United 的里程[没有过期日](https://ir.united.com/news-releases/news-release-details/united-airlines-announces-mileageplus-miles-never-expire)，弹窗会显示「不过期」。
   - My United 的 Wallet 会同步账户里列出的 Future Flight Credit 和 Travel Certificate 的剩余金额及截止日期。需要单独查询的额度可在 [United Travel Credits](https://www.united.com/en/us/fly/travel/credit.html) 用确认号或 PIN 查询。
   - 「一键抓取」核对会员号后会打开 TravelBank 明细页，读取总余额及网站列出的到期金额。金额与期限会显示在账户卡片里，并用于到期提醒。
   - 会籍进度读取 My United 当前资格年度的 PQP 和 PQF。账户有显示时，也会同步 PlusPoints 余额和分批到期日，以及 Wallet 里 United Club 单次通行证的有效期。
   **Delta Air Lines**：在「设置 › 网站」打开 Delta Air Lines 并授权读取 `www.delta.com`。插件从账户页读取 SkyMiles 可兑换里程、当前会籍和会员号尾号。SkyMiles 里程不过期。[SkyMiles 条款](https://www.delta.com/us/en/skymiles/program-resources/program-rules)
   - 「一键抓取」使用前台标签页读取账户和证书，完成后回到原标签页。访问时刷新继续使用后台标签页。所有前台读取（一键抓取、卡片刷新、登录后读取）都排队，同一时间只有一个切走你的标签页。
   - **My SkyMiles** 的 **MQD Earning Summary** 提供本资格年度已入账的 MQD。弹窗显示 Medallion 进度条、下一档差距和 12 月 31 日的资格截止日。[Medallion 资格规则](https://www.delta.com/us/en/skymiles/medallion-program/how-to-qualify)
   - **Certificates, eCredits & Vouchers** 同步账户列出的 Companion Certificate、eCredit 和未使用电子客票，也会读取网页显示的金额与到期日。证书列表加载不完整时保留上次的结果。兑换号和票号不保存。Companion Certificate 的期限用于提醒完成旅行。[Companion Certificate 条款](https://www.delta.com/us/en/booking-information/companion-certificates)
   **American Airlines AAdvantage**：打开 American Airlines 并授权读取 `www.aa.com`。插件从 **Account summary** 读取可兑换里程、页面显示的到期日、当前会籍和会员号尾号。Loyalty Points 进度条显示下一档会籍差距，资格期从 3 月 1 日到次年 2 月最后一天。[AAdvantage FAQ](https://www.aa.com/pubcontent/en_US/aadvantage-program/answers-support/aadvantage-faq.html)
   - **Travel credit** 同步账户列出的 Trip Credit 和 Flight Credit，读取金额与期限，并接入到期提醒和导出。列表加载不完整时保留原有数据。票号和旅行额度号码不保存。[American Airlines 旅行额度说明](https://www.aa.com/web/i18n/customer-service/payment-options/travel-credit.html)
   **Alaska Airlines Atmos Rewards**：打开 Alaska Airlines 并授权读取 `www.alaskaair.com`。插件从 **Account Overview** 读取可兑换积分、当前会籍、会员号尾号和当年 Status Points。进度条显示下一档会籍差距和 12 月 31 日的资格截止日。[Atmos Rewards 会籍规则](https://news.alaskaair.com/loyalty/atmos-rewards-2026-expanded-status-earning-bew-partnerships-and-exclusive-perks-announced/)
   - **Wallet** 同步资金可用余额、账户内的旅行额度、升级券及折扣／同伴票，支持到期提醒和导出。权益列表加载不完整时保留原有数据。兑换码和支付卡信息不保存。[Alaska 折扣与同伴票说明](https://www.alaskaair.com/shared/tips/AboutDiscountCodes.aspx)
   **Bilt**：Bilt 在后台标签页里**不显示会员号，也从不加载交易记录**（实测：Personal information 上只有「Member ID」几个字，号码等了 40 秒也没出来，页面文字和页面自带的数据里都没有；Rewards Activity 等了 22 秒什么都没有，Wallet 上 Bilt 卡的「Recent activity」也一直是空的），而前台不到 1 秒就全部出来。所以：
   - **一键抓取**时，插件在**前台**新开一个标签页，依次读 **Personal information**（`/account/personal-information`，取 Member ID）、**Wallet**（`/wallet`）、**Status Tracker**（`/account/status-tracker`）和 **Rewards Activity**（`/rewards/activity`），读完切回你原来的标签页，再关掉它。切到前台会关掉插件弹窗，抓取照样跑完；读完回到你原来的标签页时，插件会把弹窗重新打开，结果显示在里面，不再发通知。如果你中途切去了别的标签页或别的程序（或 Chrome 早于 127，不支持重新打开弹窗），就改发通知，10 分钟内重新打开弹窗也能看到结果。读的时候如果你自己切到别的标签页，插件不会把你拉回来。
   - **访问时不刷新 Bilt**：后台标签页认不出是谁的账户，读到的积分可能写到别人的卡片上，所以打开 bilt.com 时插件什么都不做（访问时刷新的脚本不注册在 bilt.com 上），也不为 Bilt 提示「自动刷新需要读取网站的权限」。Bilt 只在一键抓取、卡片上的刷新和登录后续读时更新；超过「数据几天没更新就提醒」的天数没更新时照常提醒。
   - **Member ID**：Bilt 只在「Account settings › Personal information」页面上显示会员号（「Member ID」后面 10 位数字）。插件先读这一页，确认是哪个账户，再读 Wallet、Status Tracker 和 Rewards Activity，所以同一个浏览器里几个人的 Bilt 账户各存一条（`bilt:` 加 Member ID 后 5 位），卡片上显示「尾号 …」。这一页还有姓名、生日和（网站已打码的）电话、邮箱：读取脚本只把「Member ID 1234567890」这一段文字带回来，其余内容不离开页面，保存的也只有后 5 位。没读到 Member ID 时这次不保存，免得写到别人的记录上。以前没有 Member ID 时存下的那条 Bilt 记录，第一次读到 Member ID 时会归到这个账户。后台标签页里这一页不显示号码（见上面），所以 Bilt 只在前台读。Bilt 的账户设置是叠在别的页面上的浮层，网站有时会先把这一页转到 `/rewards/neighborhood?openAccountSettings=…`，大约一秒后页面自己打开设置、把地址改回来；插件会等它（最多 5 秒）再读，不会当成被转走。
   - 只读不点。`src/lib/bilt.js` 解析（2026 年 11 月对照真实页面核对过）：
   - 积分和等级读每个页面都有的账户菜单（平时隐藏）：`<a href="/rewards/activity">` 里的「Your Points 58,240」和 `<a href="/account/status-tracker">` 里的「Your Status Gold」。
   - **会籍进度**从 Status Tracker 的年度累计积分和合格消费读取。两条进度条分别标出 Silver、Gold 和 Platinum 的门槛。卡片列出官网标明的当前等级有效期和升到下一档的差额。当前等级已覆盖下一整个日历年时，省略保级差额。关闭该账户的会籍进度跟踪后，同步会跳过这一页。[Bilt 会籍规则](https://support.biltrewards.com/hc/en-us/articles/5536520671117-How-do-you-earn-Bilt-Elite-Status)
   - Bilt Cash 读 Wallet 上「Redeem your Bilt Cash」后面的金额。Wallet 是分步加载的：金额先显示 $0.00 占位，Bilt 卡「Recent activity」里的日期又比金额晚约半秒。所以要等页头积分、非零金额、最近消费的日期都出来才读（页面上没有 Bilt 卡时不等最近消费）；一直是 $0.00 时保留上次的余额，并提示一句（Bilt Cash 真是 $0 时也会这样，可以忽略）。
   - Bilt 不显示积分过期日。Bilt Rewards 条款（"Account inactivity"）写的是 18 个月里没有下面任何一项，积分作废：通过账户交房租、用联名卡消费、兑换积分、参加 Bilt 的抽奖。所以按最近一次这类活动 + 18 个月推算，标注为推算值：
     - Wallet：选中的是 Bilt 卡时（「Bilt Palladium Card •••• 1234」到「Your card multipliers」之间），读它「Recent activity」里最近一笔消费的日期；还款、退款、credit 不算。只取日期，商户、金额、余额、账单一律不读、不存。轮播里选中的是别的关联卡时不读。
     - Rewards Activity：积分转出或兑换（「-10,000 pts」）都算；赚分只算用卡消费和房租（「2X Points on All Transactions」「+240 pts」），餐厅、Lyft、推荐等合作方送的积分不算。只列最近 14 天。
     - 两页读到的日期取较晚的那个。没看到这类记录时沿用上次的日期。
   - Bilt Cash 从 2026 年 10 月起按每笔赚到的月份 + 12 个月到期、先用旧的，但网页上没有分批明细（只有 Bilt App 的 Wallet 里有），所以只记余额，不提醒到期。卡片上 Bilt Cash 金额下面写「到期日在 App 里」，悬停可看原因；余额为 0 时不写。
   **Chase Ultimate Rewards**：在「设置 › 网站」启用 Chase，点「一键抓取」。插件一次读取账户列表（`/account-selector`）中各张卡的积分，按卡尾号分别保存。Chase 直接打开积分首页（`/home`）时，插件会展开 **Choose account**、读取列表余额，然后关闭自己展开的列表。只有列表里的每张卡都读到可用积分后才保存。

   **Chase Travel 酒店额度（Sapphire Preferred）**：权益在 chase.com 主站，不在 Ultimate Rewards 网站，所以 Chase 的读取权限包括 `secure.chase.com`（访问时刷新只在 Ultimate Rewards 网站上生效，不会在 chase.com 的网银页面运行）。读完卡片列表后，插件用这张卡的账户编号（只在这次刷新里用，不保存）打开它的 **Card benefits** 页。账户编号来自列表里这张卡的链接；Chase 选过卡以后，卡片列表会直接转到那张卡的首页，那里的选卡面板只有单选按钮、没有链接，这时其他卡的编号从 Chase 自己页面用的账户列表（`/rest/common/other-accounts`，只取编号和尾号）里拿，当前这张卡的编号从它首页上的链接里拿。打开后点开「$100 annual Chase Travel hotel credit」（chase.com 直接显示了额度详情时就不用点），读本年度已得 / 总额和年度结束日（「statement closing date on 7/28/2027」；只有「Renews 7/2027」时按那个月最后一天算）。chase.com 的页面一直在变动，所以权益卡片一出现就点开、额度详情一出现就读，不等页面静下来。额度按开卡周年计。已用完时到年度结束前不再读；没用完时每 7 天读一次（只有通过 Chase Travel 订酒店才会变）；过了年度结束日再读一次新年度。卡片上这张卡下面显示「Chase Travel 酒店额度」、剩余时间小标和已得 / 总额，没用完的部分进入到期汇总和提醒（「重置 2027-07-28」）。刷新结果里会写出这张卡的额度：还有剩余时写「新增 / 变化」，用完时写「Chase Travel 酒店额度已用完（$100.00 / $100.00，2027-07-28 重置）」；Freedom 的季度进度也会写（「2026 Q4 季度 5% 返现 $40.00 / $75.00」）。Chase、BofA、Discover 有几张卡时，每行前面写卡名和尾号（「Sapphire Preferred 尾号 2468 …」）。chase.com 要求重新登录时这一步报「需要登录」。
   - 有季度 5% 类别的卡下显示季度 5% 进度：Freedom Flex，以及它之前的老款 Freedom（卡名就叫「Freedom」）；Freedom Unlimited、Rise、Student 没有。季度进度只显示在选中这张卡时的积分首页上，所以读完列表后，对每张还没读到进度的这类卡，插件会在自己的标签页里打开它的积分首页（就是列表里「Choose Freedom Flex」那一行的链接）读这张卡的可用积分和进度；有几张就依次读几张，某一张没切过去（Chase 停在别的卡上）就这次跳过它、保留上次的进度，其余照读。最后打开原来选中那张卡的首页，让 Chase 记住的仍是你选的卡。这些卡的首页上不再点开 Choose account：各卡余额刚从列表读过，网页弹窗也挡不住这一步；进入 Ultimate Rewards 时还没选过卡（停在账户列表），读完就留在最后读的那张。卡片链接里的账户编号只用来打开页面，不保存，也不写进调试日志。读你自己打开着的 Chase 标签页时，以及登录后续读（「前往 Chase 官网」，读的是你登录的那个标签页）之后，切换都在插件另开的标签页里做，读完关掉，不动你的标签页。
   - 一键抓取、卡片上的刷新和登录后续读都在**前台**标签页里读 Chase，读完切回你原来的标签页（和 Bilt 一样，弹窗会重新打开显示结果）：在后台标签页里，Chase 的卡片列表要十几秒才出来或一直不出来（Chase 自己的页面组件在后台渲染得很慢），就读不全卡片、找不到 Flex 的首页；余额和季度进度条本身在后台能读到。访问时刷新从不为 Chase 开后台标签页，只读你正在看的页面、什么都不点：在卡片列表页，读列表上显示的所有卡（有一行没显示积分就不保存）；在某张卡的首页，只更新这一张卡的可用积分，页面上有季度进度条时（Freedom 系列）一起更新进度，其他卡不动、也不会被当成已不在列表。这张卡还没存过（等下次读卡片列表时加上），或两个 Chase 账号都有这个尾号、又分不清当前登录的是哪个时，这次不保存。页面显示返现时按 $75 画条，显示合格消费时按 $1,500 画条，只有数值进度条时显示百分比。只读到卡片列表时保留本季上次读数，进入新季度后显示「待同步」。
   - 同一个 Chase 账户列表中的卡合并为一张弹窗卡片，顶部显示积分合计，下方保留各卡余额。每张卡显示 Chase 列表里的卡名和尾号（例如「Sapphire Preferred 尾号 2468」），卡名去掉了开头的 Chase、结尾的 Card 和 ®/℠/™；列表那一行没写卡名时只显示尾号，已经读到过的卡名会保留。
   - 一张卡从 Chase 的列表里消失（销卡或换了卡号）后，它仍留在这张弹窗卡片里，余额位置写「已不在列表」，悬停显示从哪天起不在、上次读到多少分。它不计入积分合计，不算「需要刷新」，也不会被当成另一个 Chase 账号；不需要了就在它右边的「…」里删除。之后又出现在列表里，就照常读取。两张卡的账号关掉一张时，剩下那张仍认作同一个账号（列表里只剩这个账号原有的卡）。
   - 需要登录时，点「前往 Chase 官网」，在 Chrome 标签页完成登录。页面显示余额后会自动接着抓取，即使关掉了访问时自动刷新。续抓最多等待 10 分钟。关闭官网标签页或在弹窗点「取消等待」即可结束。等待结束后，可从已打开的账户列表或积分首页点「从当前积分页读取」。
   - 网站权限限于 `ultimaterewardspoints.chase.com`。读取脚本只返回余额匹配项（含卡尾号、卡名）及季度进度读数。积分在账户正常开放期间不过期。[Chase 积分规则](https://www.chase.com/personal/credit-cards/education/rewards-benefits/best-way-chase-points)

   **Bank of America Customized Cash Rewards（BoA 123）**：在「设置 › 网站」启用并登录 secure.bankofamerica.com 后点刷新。插件在自己的后台标签页里先打开账户总览，从中找出每张 Customized Cash Rewards 卡，再经该卡在总览里的链接逐张打开它的 Rewards 页（不保存卡的专属地址），按尾号分别读取 3% 自选类别、可用返现，以及「See spending progress」里的本季合并消费和上限。其他卡种会跳过。未登录时提示先登录。同一次登录读到的几张卡合并为一张弹窗卡片：顶部是 Cash Rewards 合计，每张卡一行（尾号和它的可用返现），下面是它的自选类别和本季进度。访问 BofA 的任何页面（已登录、今天还没读过）时，和其他网站一样在后台标签页里完整读一遍。

   **American Express**：在「设置 › 网站」启用并登录 global.americanexpress.com 后点刷新，或直接打开 **Rewards & Benefits › Benefits** 页（访问时就地读取；访问 Amex 的其他页面时，今天还没读过就在后台标签页里读 Benefits 页）。插件读页面顶部卡片选择器里当前选中的那张卡（卡名和 5 位尾号）和「Benefits Activity」里的每月额度（如「$300 Brilliant Dining Credit」）：本月已得 / 每月上限和本月还剩几天（「剩 6 天」，月底那天写「今天截止」），按「earned Nov」标的月份算；消费目标（如「Brilliant Earned Choice Award」）不读。卡片标题是「Amex」加上去掉「American Express」「Card」后的卡名（「Amex Marriott Bonvoy Brilliant」），太长时折成两行。进了新的月份而还没重新读到时显示「待同步」。刷新结果里写出每项额度读到的数（「Brilliant Dining Credit $10.00 / $25.00」，之后用了更多时写「$10.00 → $25.00」）。只读当前选中的卡：有多张 Amex 卡时，在 Amex 切换到另一张卡再读。读取权限限于 `global.americanexpress.com`。

   **Discover**：Discover 卡已迁到 Capital One 官网管理（2026 年 11 月起，`card.discover.com` 只会把你登出）。在「设置 › 网站」启用 Discover，在 Capital One 登录后点「一键抓取」。插件先读 **Account Summary**（`/accountSummary`），从账户列表里挑出 Discover 卡（卡面名称含「Discover」，Capital One 自己的卡不读），记下尾号；再依次打开每张 Discover 卡的返现页（`/Card/…/rewards`），读「5% cash back calendar」里本季度那一格的已赚返现和上限（「$18.42 earned out of $75」），页头的卡尾号要和列表里的一致才保存。本季度还没激活时显示「待激活」，并每季提醒一次去激活；跨季度而尚未读到新进度时显示「待同步」。Discover it Chrome、Miles、Secured、Business 没有轮换 5% 类别，不打开返现页，直接显示「不适用」。直接打开这两种页面时，Capital One 会先跳到网站根目录，再由页面自己转过去；插件会等它（最多 5 秒）再读。同一次登录的几张 Discover 卡合并为一张弹窗卡片：顶部是 Discover Rewards 合计，每张卡一行（卡名、尾号和返现），下面是它的季度进度。访问 Capital One 的任何页面（已登录、今天还没读过）时，在后台标签页里完整读一遍，包括每张卡的返现日历。读取权限限于 `myaccounts.capitalone.com`，激活仍在 Capital One 官网完成。
4. 每个网站的规则写在 `src/lib/programs.js` 里：要打开哪些页面、等什么出现、要点哪个按钮、怎么判断已登录。
5. 结果存进 `chrome.storage.local`。会员号和卡号优先保存官网提供的最后 5 位。官网只显示 4 位时保存 4 位。旧的 4 位记录继续可读。航空和酒店的页面显示完整会员号时，另存一份完整号码，只给卡片上的复制按钮用：卡片照样只显示尾号，脱敏导出里没有它，调试日志也不记。银行的卡号和 Bilt 的 Member ID 始终只存尾号。
6. 后台每 6 小时检查一次，按「提前 180 / 60 / 7 天」发通知（可在设置里改）。错过的提醒会补发，每个档位只发一次。券列表超过 30 天没刷新也会提醒；点通知会打开对应网站的账户页面。
7. 第一次抓取成功后，弹窗问一次要不要通知。选「需要」会发一条测试通知，问你看到没有：插件只能知道 Chrome 有没有拦截它，系统有没有显示出来没有接口能查。没看到就按 macOS / Windows 列出打开通知的步骤，改完可以再发一条测试。选「不用了」或在「设置 › 提醒」关掉「系统通知」后不再弹任何通知，工具栏角标照常；关闭期间到点的提醒算作已发，重新打开不会一下补发一堆。这个开关只保存设置，不会自动发通知；想测试时点下面的「发一条测试通知」。

弹窗主界面只做「看」，最上面一行说当前最该做的一件事，最多一个按钮，按这个顺序挑：开了自动刷新但缺少网站权限 › 新打开的网站还没抓过 › 有账户的数据超过设置里的天数没更新（这时下面有醒目的「刷新」大按钮，只抓这一行点到的网站）› 第一次抓取成功后问一次要不要通知 › 一切正常时这一行不显示。更新时间看每张卡片右上角，它写着这张卡自己什么时候读过；顶部只写一个时间会让人以为全部都是那时更新的。航空和酒店卡片上「尾号 xxxxx」后面有一个复制图标，点它复制完整会员号，图标变成对勾并提示「已复制完整会员号」。复制只由这个小图标触发，点尾号文字本身或卡片其他地方都不会改动剪贴板；没读到过完整号码的账户、银行卡和「隐藏数字」时不显示这个图标。「一键抓取」是弹窗右上角那个蓝色的刷新图标，一直在，抓全部网站；抓取中图标会转。1 小时内已经读全过的网站（上次抓取每一页都读到、这个网站的每个账户都在这 1 小时内更新过）这次跳过，结果里合成一行「1 小时内读全过」；比如只为重试一个没登录的网站再点一次，其他刚读完的网站不会再开一遍。上次只读到一部分、出错、超时，或同一网站还有别的账户没在这 1 小时内更新（可能刚切换了登录）时照常抓。要强制重读某个网站，点它卡片上的刷新，卡片刷新和「刷新」大按钮从不跳过。

每张卡片右上角是「3 天前更新」和一个小刷新图标，点它只抓这一家。某个网站上次没登录、被网页弹窗挡住或超时，不占顶部那一行，卡片上照样写上次更新的时间，悬停时多一句说明（「上次抓取时没登录」「上次抓取超时」）；已保存的数据照常显示。点刷新图标时，已知没登录就直接打开网站等你登录，抓的时候才发现没登录也一样转去登录；登录后只读这一家（Chase 用自己的流程）。设置是单独的一页，改动立即保存，导出和清空数据也在那里。

下面汇总 60 天内要到期的券、额度和积分，标题直接写结论（「3 项快到期」）。同一账户里一模一样的项目合并成一行（「×2」），点一行会滚到对应的账户卡片并闪一下。7 天内标红，剩 8–60 天标橙，工具栏角标也统计 60 天内到期的项目。60 天内没有到期项目时，显示下一项和它的到期时间。有账户数据超过设置的更新期限时，空状态会隐藏，页面顶部会提示刷新。

「一键抓取」会请求读取所选网站的权限，可在「设置 › 网站」最下面的「读取权限」一行收回（会先确认）。收回的网站（在 Chrome 的扩展菜单里撤销也算）不会被再次悄悄申请：Chrome 对扩展自己收回过的权限，再申请时往往不弹窗就直接给回。之后点刷新或去登录，这个网站会被跳过，结果里写「读取权限已收回」并给一个「重新授权并抓取」按钮；顶部也不再提示它缺权限。重新授权后恢复正常。授权弹窗关闭插件弹窗时，获准的抓取会在后台继续，结束后会发通知。

## 自动更新

在弹窗的「设置」里开关。访问时刷新**默认开**，只刷新已打开的同步项目，并使用对应的网站读取权限（第一次「一键抓取」时授予，之前什么都不会发生）。开始卡片会说明访问时刷新默认开、可以关。

插件怎么知道你打开了这些网站：在同步、已授权、并且开着访问时刷新的网站上（Bilt 除外，见上面 Bilt 一节），注册一个很小的内容脚本（`src/page/visit.js`）。页面加载完、或单页网站换了地址时，它通知后台。后台脚本只为这些网站醒来，你浏览别的网站时它不运行；它不监听所有标签页的事件。只有在等你登录（登录后续读、Chase 登录）的那几分钟里，后台才监听标签页事件，用来看那个标签页有没有退出、登录或被关掉，等待结束就不再监听。开关网站、开关访问时刷新、授予或收回权限时，脚本跟着更新；已经打开的页面要刷新一次才会带上它。

没有定时在后台刷新：这些网站的登录几小时到几天就过期，定时打开的标签页基本只会碰到登录页，等于定时提醒你去登录。所以改为靠「数据该刷新了」的提醒（见下面）。

- **访问这些网站时刷新**：
  - 在 Hyatt 的 My Awards 或 Account Activity 页面上，直接读当前页，不产生额外的网络请求。读的是你正在看的页面，所以只读已经显示出来的内容：不点「Show more」、不滚动。券列表还有「Show more」没展开时，这次读到的列表不完整，不会替换已存的券；完整列表交给下面那种每天一次的后台读取（今天还没刷新过才会开）。Marriott 的券要点按钮才出来，所以不碰你正在看的页面，直接走后台刷新。
  - Chase 只在你正在看的页面上读，不开后台标签页（见上面 Chase 一节）。
  - Bilt 不读（见上面 Bilt 一节）。
  - 在其他页面上（比如首页），先确认你已登录（Hyatt 页头 `data-locator="account-panel"`、Marriott 页头 `data-testid="common-static-SignInDrawer"` 里有名字），再看这个网站今天（按本地日期）有没有刷新过；都满足时，在后台刷新这个网站。没登录时什么都不做，也不算尝试过（退出登录后页头显示 "Sign In / Join"，2026 年 11 月核对过）。每天第一次打开已登录的 Hyatt 页面时刷新一次。
  - 刚登录也算：同一个标签页 2 分钟内只读一次，但只有真正读到才算；没登录的那次检查不占这 2 分钟。检查还在等页面时你登录了、页面重新加载，检查结束后会对新页面再查一次，所以登录后跳回来的页面会马上刷新。
- **「该刷新了」提醒**：某个账户的数据超过「设置 › 提醒 › 数据几天没更新就提醒」的天数（默认 30）没更新，发一次系统通知，刷新后重新计时。点这条通知，插件打开那个网站，等你登录这个账户后自动读取（和下面的登录后续读一样；已经登录的话直接读）。没有那个网站的读取权限时只打开网站。
- **登录后续读**：点「该刷新了」的通知，或没登录的网站卡片上的刷新图标、抓取结果里的「登录 xxx.com」，插件会打开那个网站，并在 10 分钟内等你登录：这个标签页一显示已登录（同访问时刷新的页头判断），就自己去读账户页，结果显示在弹窗里（不另发通知：登录的就是你自己，打开弹窗就能看到）。和「访问时刷新」开没开无关。等待期间弹窗顶部显示「等待登录 …」，可以「回到网站」或「取消等待」；关掉那个标签页也会结束等待。Chase 用自己的流程（见上面 Chase 一节），按钮和通知的用法一样，读完同样不发通知。
  - 账户页先加载出来、读的时候网站才把标签页转去登录页（Hyatt 登录过期时就会这样），同样按没登录处理：结果里给出登录按钮，不会报「页面还没加载出内容」。
  - 只能刷新当前登录的那个账号。访问时刷新也只看这个网站上次读到的那个账号今天读过没有：另一个账号刚读过，不会挡住它。不知道当前登录的是谁时（比如上次没登录），这个网站任何一个账号今天读过就不再读。

## 多个账户

一个 Chrome profile 里每个网站同时只能登录一个账户，所以要管家里几个人的账户，就在同一个浏览器里轮流登录。插件不用你先建「谁的账户」，账户按会员号区分，所有账户的卡片都显示在同一页：

- **登录哪个账户，就加哪个账户**：插件读到一个没见过的会员号（Chase 是一组没见过的卡），就自动多一张卡。不管这次读取是一键抓取、访问时刷新还是登录后续读，都一样；读到已经存过的账户就更新它。
- **添加账户**：点那个网站卡片右上角的「…」，选「登录另一个账户」。插件打开那个网站，先等你退出当前登录的账户，再登录你要加的那个，读完自动加到卡片里，结果框写「已添加账户 尾号 …」。登录的还是原来那个账户时，插件照样更新它的卡，然后继续等你换个账户。流程和卡片上的「切换账户并抓取」一样，见「登录后续读」。还没有账户的网站，在设置里开启后，主页顶部会写「… 还没抓取」，点「抓取」就行。
- **读不到会员号就不加**：这样分不出登录的是不是另一个账户，这次不保存，结果里会写明原因。
- **只有你能删卡**：插件从不自动删账户。删除在卡片右上角的「…」里：单个账户是「删除这条记录」；Chase 一个登录下的整组卡是「删除这组卡」，组里单张卡也能单独删。Chase 列表里不见了的卡只标成「已不在列表」，不会删掉（见上面 Chase 一节）。
- **刷新状态对所有账户都检查**：每个账户超过设置的天数没更新，都会进「需要刷新」和「该刷新了」通知，不管它的网站当前登录的是谁。网站当前登录的是别的账户时，卡片上写「网站当前登录的是尾号 …」，卡片的刷新图标和顶部按钮都是「切换账户并抓取」，通知也会这么提示。

页面还没渲染完时，自动抓取不会用空的券列表覆盖已经存的数据。

## 安装测试

1. 打开 `chrome://extensions`
2. 打开右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择这个文件夹（有 `manifest.json` 的那一层）
4. 把插件固定到工具栏，在弹窗打开要同步的项目，登录对应的网站，再点右上角的刷新图标（一键抓取）并授权。

改了代码之后，在 `chrome://extensions` 里点插件卡片上的刷新按钮，再重新打开弹窗。

积分有效期写在积分（United 是里程）那一格里，大数字下面一两行小字。Hyatt、Marriott、Hilton、IHG、Bilt 的积分和 American 的里程都是「一段时间没有合格活动才过期」，每次合格活动日期就往后推。所以离过期还远（超过设置里最早的那档提醒，默认 180 天）时只写一行「持续有效」，悬停时说明规则、最近一次活动和由此算出的最早过期日（American 的账户页只给到期日，就写网站显示的日期）；进入提醒范围后才显示「日期 到期」和「还有 …」。抓取结果里也不报「积分到期日往后推了」这种例行变化（日期提前或已进入提醒范围时照常报）。推算的日期标灰色的「· 推算」，只是说明来源。

剩余时间按年月日写：「剩 19 天」「剩 3 个月 18 天」「剩 1 年 2 个月」（一年以上不写天）。券的标签、积分有效期下面的「还有 …」、会籍截止日和到期通知都用这个写法。

截图或分享前，点右上角齿轮左边的眼睛图标（点了变成蓝色的闭眼）。规则是：能看出你是谁、有多少、花了多少的隐藏，看得出会籍到哪一级、什么时候到期的保留。
- 隐藏：会员号和卡号（卡片上不再显示尾号；同一网站有几个账户时写「账户 1」「账户 2」）；所有能兑换的余额：积分、里程、PlusPoints（包括每一笔「PlusPoints 40 点」）、Bilt Cash、TravelBank、Discover 返现；所有美元金额：各种额度、Bilt / Hilton 合格消费、Delta MQD、季度 5% 和 BoA 的消费或返现（上限是卡的规定，照常显示，如「$••• / $75」，进度条不显示）。抓取结果里的这些数字也一样。弹窗里打码的地方画成灰色色块。
- 保留：会籍等级、券名和张数（Free Night ×2、通行证 1 张）、到期日、剩余时间，以及不是美元的保级进度（房晚、入住次数、基础 / 合格积分、PQP / PQF、Status Points、Loyalty Points）。

打开时导出的 CSV / JSON 也打码（文件名带 `-masked`，账户写成 `hyatt:*****`），按钮上会注明。再点一下恢复；开关会记住。规则在 `src/lib/mask.js`。

每个网站显示自己的图标：插件用 `favicon` 权限读取 Chrome 本地缓存的网站图标（不联网），读不到时显示带品牌色的缩写。删除某个账户的本地数据在卡片右上角的「…」里。

不是每个人都在冲会籍：在有会籍进度的卡片上点「…」›「不跟踪会籍进度」，这个账户的卡片就不再显示进度条（会籍标签照常显示），抓取结果不报房晚、PQP 这类进度变化，导出也不含进度。Hyatt 的 Account Overview 和 IHG 的 Earning Summary 只用来读进度，这时刷新会跳过这一页，少开一个页面。已存的进度数据保留；选「跟踪会籍进度」恢复，下次刷新再读最新的。这个选择跟着账户走（存在账户记录里），改尾号也不会丢。

账户卡片的顺序可以自己排：拖卡片标题左边的「⠿」（鼠标移到卡片上才明显），或用 Tab 选中它再按上下方向键。顺序存在弹窗自己的 `localStorage` 里，新加的账户排在最后。

数据新的时候卡片上不写「更新于」。账户里没有券时卡片上什么也不写，只有从没读到过券时才写「还没读到券」。某一项超过设置里的天数（默认 30 天）没读到，只在那一项旁边出现黄色的「1 个月 2 天前」：积分余额、Bilt Cash、TravelBank、PlusPoints、会籍进度、券列表各自记着上次读到的时间，所以一个项目里只有过期的那一项会被标出来。

悬停提示只放在后面带小圆圈 i 的文字（规则、推算方法、上次没抓成的原因、不在列表的说明）、剩余时间小标（看具体日期）、会籍门槛和截止日、被截断的类别上；按钮、拖动手柄、到期汇总的行和「N 天前」小标没有悬停提示，读屏软件仍能读到它们的说明。

带小圆圈「!」的地方，鼠标停一下会显示说明（积分有效期、有详情的券、会籍进度的刻度）。

弹窗「设置」里的「外观」可以选跟随系统（默认）、浅色或深色，点了立即生效，存在弹窗自己的 `localStorage` 里。配色用 CSS 的 `light-dark()`，所以需要 Chrome 123 或更新版本。

「外观」下面的「语言」可以选跟随浏览器（默认：Chrome 是中文就用中文，否则用 English）、中文或 English，点了立即生效。选择存在 `chrome.storage.local`（`language`），后台的系统通知和抓取结果也用同一种语言；「清空所有数据」不清它。界面文字在代码里用中文写，经 `src/lib/i18n.js` 的 `t()` 查 `src/lib/i18n-en.js` 得到英文；`test/i18n.test.js` 检查每句中文都有英文。抓取时写下的警告和 IHG 券的预订／住宿窗口按当时的语言保存，切换语言后下次抓取才会换过来。

如果抓取结果不对，「一键抓取」的结果里会在对应页面下面显示警告，可以据此调整 `src/lib/` 里对应的解析器。

抓取超时时，结果、通知和卡片的悬停说明都只写「抓取超时（1 分钟）」；卡在哪一页、哪个环节只记在调试日志的 `timeout` 行里。账户页加载后自己跳去登录页（比如 IHG 没登录时），读取会马上停下，按没登录处理，不会等到超时；被转去同一网站的其他页面时（比如 Bilt 没登录时转去 Neighborhood Benefits），先看那一页有没有显示已登录，没有就按没登录处理。

设置里的「诊断信息」是调试日志：每次抓取的开始和结束、每一页的加载和读取用时、超时停在哪一步、出错的位置；券的替换、增减和弹窗里显示的数量；你改过的设置（开关了哪些网站、两种自动刷新、系统通知、提醒天数，只记改了什么和新值）和网站权限的授予、收回。复制时开头一行写当前的同步项目、两种自动刷新和系统通知的状态。

网站改版时用来定位的几项：每一页记下等待账户数据时各个条件的结果（`checks`：作为依据的元素找到没有、它的文字对不对、页面文字匹配没有、出现登录框没有）、读取依赖的每个选择器在页面上找到几个（`anchors`，含各网站解析用的标记，例如 Hyatt 的 `data-locator`），以及解析读到了哪些内容（`found`：会员号、等级、余额、过期日、最近活动、会籍进度、券列表、额度、Chase 卡名）。某个计数变成 0、某项从 `found` 里消失，就是网站改掉的地方。要修解析时，先登录那个网站，在出问题、显示着账户数据的那一页打开插件（登录页读不了，例如 Chase 登录在 secure.chase.com 上，也用不上），点「诊断信息 › 查看当前页面结构」：先在框里看全文，再点「复制」。网站的其他页面（例如 Hyatt 的 /loyalty、Chase 积分站的其他页）也能取，同时会列出插件读的那几页（可以直接点开）；还没授予那个网站的读取权限时，Chrome 不让插件看到标签页的网址，会提示先授权。页面结构只有标签和几种属性（id、class、role、type、name、href 路径、`data-testid`、`data-locator`、`data-js`，以及 Chase 选择器用到的 `wa_lnk`、`list-type`），三位以上的数字换成 `#`，文字只留形状（字母变 a/A、数字变 9、中日韩文字变「字」），不含原文。点「查看调试日志」先看全文，再点「复制」交给开发者。日志只记白名单里的字段（项目和页面的标识、环节代号、毫秒数、次数、天数、是否），**不含会员号、余额、金额、券名、日期、网页内容和网址**；程序报错信息里的网址只留域名，三位以上的数字换成 `#`。日志只存在这个浏览器里，保留最近 7 天、最多 500 条，「清空」或「清空所有数据」会删掉它。规则在 `src/lib/debug-log.js`，`test/background.test.js` 会把整个抓取流程跑一遍，确认日志里找不到抓到的任何个人数据。

每次读一页（一键抓取、访问时刷新、登录后续读，读到了或没读到），读完都会用同一种方法留下这一页当时的结构，并记下标签页当时在前台还是后台、是否加载完；超时的话留下的是超时那一刻的结构。标签页被转去别的页面（包括被转去登录页）、项目已关闭、读完又取消保存时不留。每个网站的每一页只留最近一次，各存一项，读一页只写这一页（不会每次把所有页面结构重写一遍），存在这个浏览器里，全部加起来不超过约 300 万字符，超出时先删最旧的；日志里每留一页多一行 `outline.saved`（`ok=` 是这次读到没有）。这些结构接在调试日志的最后，「查看调试日志」和「复制」都带着，不用另外去取；每页的标题行写着网站、哪一页、路径（和日志里其他路径一样处理）、读到了或失败原因、是哪种抓取、时间和前台/后台。和日志一样只带最近 7 天的。这样后台标签页里读出问题时，能对比同一页读到时和读不到时页面上有什么。注意：页面结构比日志长得多，同步的网站多时，复制出来的内容会很长。「清空」调试日志或「清空所有数据」会一起删掉。预览页加 `?outlines=0` 显示日志后面没有页面结构时的样子。

排查 Hilton 免房券时，搜索 `program=hilton`。`awards.apply` 记录保留或覆盖旧列表的原因和前后数量。`awards.diff` 记录抓取摘要算出的新增和移除数量。弹窗显示主页面时，`awards.view` 记录账户卡片显示的券数、因过期而隐藏的券数，以及总览的快到期条目数。`awards.status` 记录一键抓取结果显示的变化条数和布局。

## 开发

```bash
npm install                  # 只装测试用的 jsdom（插件本身没有依赖）
npm test                     # 全部测试（Node 20+，几秒钟）
python3 scripts/make-icons.py  # 重新生成图标
python3 -m http.server 8765    # 然后打开 http://127.0.0.1:8765/dev/preview.html 预览弹窗
```

`dev/preview.html` 用模拟的 `chrome.*` API 和 `test/fixtures/` 里的账户样例加载弹窗。查询参数包括 `?empty=1`（无数据）、`?auto=1`（打开自动功能）、`?perm=0&grant=0`（模拟拒绝授权）、`?login=0`（所选项目都没登录）、`?united=0`（United 没登录）以及 `?twohyatt=1`（第二个 Hyatt 账户，网站当前登录的是第一个）。加 `&addread=1` 时，「登录另一个」过 1.5 秒会读到一个新账户并加上。`?all=1&chasegone=1` 显示一张已不在 Chase 列表里的卡。

测试分几层：
- **解析和规则**（`test/<网站>.test.js`、`lib.test.js` 等）：读到的页面文字怎么变成账户数据，用 `test/fixtures/` 里合成的页面。
- **页面读取**（`read-page-dom.test.js`）：用 jsdom 搭出各网站读取依赖的那部分页面，跑真正的 `readPage()`，包括点开面板再关上、shadow root 里的列表和链接、季度进度条、Marriott 的账户抽屉和 United 的分区标题，以及登录检测。`test-support/dom.js` 补上 jsdom 没有的 `innerText` 和元素可见性。
- **真实页面结构**（`page-structure.test.js`）：`test/fixtures/outlines/` 存的是调试日志里「读过的页面结构」（只有标签、几种属性和文字形状），检查读取用的选择器在真实页面上还找得到元素。网站改版后，把新的结构存进去、让测试指向它。
- **后台流程**（`background-runs`、`background-chase`、`background-visits`）：在模拟的 `chrome.*`（`test-support/fake-chrome.js`）里跑整个后台。每个测试开始前 `reset()` 回到全新安装、所有网站都选中的状态，需要已有账户的测试自己先 `readAll()`，所以每个测试单独跑也能过（`node --test --test-name-pattern="…" 文件`）。
- **弹窗**（`popup-chase.test.js`）：用 jsdom 渲染 Chase 卡片，核对卡名、合计、季度进度和隐藏数字。
- 等待类代码（页面稳定、标签页跳转）的测试用 `test-support/instant-clock.js`：`setTimeout` 和 `Date.now()` 走虚拟时间，没事可做时直接跳到下一个定时器，所以不用真等几秒。

`dev/read-page-test.html` 在真浏览器里测 `readPage()`，模拟延迟渲染、「Show more」分页、滚动懒加载，以及不该被点的链接和表单。`dev/read-page-open-test.html` 测 Marriott 的 Awards 面板。`dev/read-page-hilton-test.html` 测 Hilton 的奖励弹窗，包括当前券比已使用的券更晚加载的情况。页面上都显示 PASS / FAIL。

## 文件

| 路径 | 作用 |
|---|---|
| `manifest.json` | MV3 配置和各项目的可选网站权限 |
| `src/background.js` | 后台入口，只负责注册 Chrome 事件 |
| `src/background/` | 后台各模块：标签页和时限（`tabs`）、存储（`state`）、读取页面（`capture`）、一键抓取（`one-click`）、自动刷新（`auto`）、登录后续读（`login-wait`，Chase 是 `chase-login`）、等待登录时监听标签页（`tab-watch`）、通知（`notify`）、调试日志（`debug`）、弹窗请求（`messages`） |
| `src/page/read-page.js` | 注入页面的读取函数：等待渲染、点开面板、展开「显示更多」、触发懒加载；以及判断是否已登录 |
| `src/page/visit.js` | 访问时刷新的内容脚本：只在同步、已授权的网站上运行，页面加载完时通知后台 |
| `src/popup/` | 弹窗界面：入口 `popup.js`、共享状态 `ui.js`、`dom.js`，每块界面一个 `views/*.js` |
| `src/lib/programs.js` | 支持的计划和各自的规则（打开哪些页面、等什么、点什么、怎么判断登录），以及各计划的特殊余额等声明 |
| `src/lib/read-options.js` | 各计划交给读取函数的配置项说明和校验 |
| `src/lib/capture-policy.js`、`dialog-block.js` | 读到的页面怎么处理：保存还是跳过、结果怎么归类、网页弹窗挡住时怎么办 |
| `src/lib/balances.js` | 积分以外的余额（Bilt Cash、TravelBank 等）的显示、变动和导出 |
| `src/lib/debug-log.js` | 调试日志的字段白名单和复制出来的格式 |
| `src/lib/schedule.js` | 判断访问网站时该不该读 |
| `src/lib/hyatt.js`、`marriott.js`、`hilton.js`、`ihg.js`、`united.js`、`delta.js`、`american.js`、`alaska.js`、`bilt.js`、`chase.js` | 各计划的账户页面解析 |
| `src/lib/awards.js` | 两边共用的券分类、去重 |
| `src/lib/store.js` | 合并多次抓取（新会员号就是新账户）、生成弹窗数据 |
| `src/lib/signed-in.js` | 网站当前登录的是哪个账户、登录等待在等谁（某个账户，或另一个账户） |
| `src/lib/reminders.js` | 计算该发哪些提醒 |
| `src/lib/tiers.js` | 酒店会籍门槛和离下一级的差距 |
| `src/lib/dates.js`、`text.js`、`export.js` | 日期、HTML 转文本、CSV/JSON 导出 |
| `test/` | 测试和**合成**的测试页面：结构照真实页面写，数据是编的；`test/fixtures/outlines/` 是调试日志里的真实页面结构（不含文字） |
| `test-support/` | 测试共用的模拟 `chrome.*`、jsdom 页面、虚拟时钟、从页面结构重建 DOM |

## 已知限制

- 2026 年 11 月对照真实页面核对过：页头的 `data-locator`、Account Activity 的地址和活动卡片结构、「没有券」的提示。**券卡片（`description` / `expiration`）还没核对过**，当时用来核对的账号里没有券；自动展开按钮靠按钮文字识别，也没在真实页面上点过。
- 按 World of Hyatt 条款（"(a) Inactivity"），兑换免房券不算账户活动，插件也不算。转赠奖励算活动但不动积分，插件认不出来，这时推算出的日期会偏早。持有有效的 Hyatt 联名卡时积分不会因不活跃过期，插件目前不知道你有没有卡，仍会推算和提醒。
- Hyatt 的一键抓取和后台读取固定打开 `en-US` 页面；你自己打开 `zh-CN` 页面触发自动抓取时，能认「2026年10月14日」和「积分」，其他语言的活动页可能推算不出积分过期日。
- Marriott：2026 年 11 月对照一个已登录、有免房券的账号核对过积分卡片、页头和 Awards 面板。**没核对过**：退出登录时页头的样子（按显示 "Sign In / Join" 处理）、Nightly Upgrade Award 的具体样子（那个账号是 0 张）、非英文页面。
- Hilton 在 2026 年 11 月用真实已登录、无券的账户核对过积分余额和总览布局。持券奖励面板用合成页面测试。
- IHG 在 2026 年 11 月用已登录的精英会员账户核对过账户总览、无券状态和活动字段。持券和 Club 会员的分支使用合成样例测试。
- 已在真实登录会话中验证从 Chase 积分首页的 **Choose account** 读取三张卡。独立账户列表（`/account-selector`）用合成页面验证。
- 用页码翻页（1、2、3 / Next）的列表不会自动翻。
- 后台标签页不渲染画面，所以用 `IntersectionObserver` 做的懒加载在后台标签页里不会触发（监听 scroll 事件的懒加载可以）；打开页面时的自动抓取不受影响。
- Hyatt 改版后解析可能失效。

## 免责声明

- 本项目仅供学习和研究，与 Hyatt、Marriott、Hilton、IHG、United、Delta、American Airlines、Alaska Airlines、Bilt、Chase、Discover、Bank of America、American Express 等公司无关，也未获得它们的授权或认可。
- 插件只读取你自己在浏览器里已登录的页面，数据只存在本机，不上传任何地方（详见 [隐私政策](PRIVACY.md)）。但它会替你打开和读取网站页面，**无法保证不会触发网站的风控，或导致账户被限制、封禁**。使用前请自行判断风险。
- 读到的积分、券、额度和到期日可能因网站改版或解析错误而不准确，一切以官网为准；插件没提醒或提醒错了造成的损失（比如积分或券过期），作者不承担责任。

## 隐私政策

数据只存在你的浏览器里，插件没有服务器，不收集统计，不把数据发给任何人。读哪些数据、存在哪、怎么删，见 [PRIVACY.md](PRIVACY.md)。

## 许可证

AwardOwl 使用 [MIT 许可证](LICENSE)。
