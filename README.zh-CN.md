<div align="center">

<img src="icons/icon-128.png" width="96" alt="AwardOwl">

# AwardOwl

### 积分不会敲门告别，猫头鹰替你守夜。

**酒店房晚、航空里程、信用卡额度，收进一个安静的弹窗。**<br>
Hyatt、Marriott、Hilton、IHG、United、Delta、American、Alaska、Aeroplan、Cathay、JAL、Bilt、Chase、Discover、Bank of America 和 American Express：<br>
从你已经登录的页面读取，只存在你的浏览器里，快到期前提醒你。

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-111111?logo=googlechrome&logoColor=white)
![Chrome 123+](https://img.shields.io/badge/Chrome-123%2B-111111)
![只在本地](https://img.shields.io/badge/%E6%95%B0%E6%8D%AE-%E5%8F%AA%E5%9C%A8%E6%9C%AC%E5%9C%B0-111111)
![License MIT](https://img.shields.io/badge/license-MIT-111111)

**[快速开始](#快速开始)** &nbsp;·&nbsp; **[支持的计划](#支持的计划)** &nbsp;·&nbsp; **[功能](#功能)** &nbsp;·&nbsp; **[开发](#开发)** &nbsp;·&nbsp; **[隐私](#隐私)** &nbsp;·&nbsp; [English](README.md) · **简体中文**

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-zh-dark.png">
  <img src="docs/images/hero-zh-light.png" width="420" alt="AwardOwl 弹窗：6 项快到期、Amex 餐饮额度进度，以及 World of Hyatt 卡片上的积分、会籍进度和免房券">
</picture>

</div>

<br>

## 适合你吗？

- 你在好几家酒店、航空公司和信用卡上都有积分、券和额度，其中一些会悄悄过期。
- 你不想把这些账号交给第三方服务来管。
- 你想要一张清单，告诉你什么最先到期，并在到期前几天提醒你。

AwardOwl 是一个完全在你电脑上运行的 Chrome 插件。它打开你已经登录的账户页面，读取上面显示的内容，结果存进 `chrome.storage.local`。没有服务器，不用注册，不收集统计。

**不适合你**，如果你想要手机 App、多设备同步的云端面板，或者能替你订房、转点、兑换的工具：AwardOwl 只读不写。

## 快速开始

**1 · 加载插件。** AwardOwl 还没有上架 Chrome 应用商店。

```text
chrome://extensions  →  打开「开发者模式」  →  「加载已解压的扩展程序」  →  选这个文件夹（有 manifest.json 的那一层）
```

**2 · 选网站，登录。** 把 AwardOwl 固定到工具栏并打开。「开始使用」卡片列出所有计划：打开你用的那些，再像平时一样在 Chrome 里登录这些网站。

**3 · 抓取。** 点「开始抓取」（以后是右上角蓝色的刷新图标）。Chrome 会就你选的网站询问一次读取权限。每个网站最多读 1 分钟；弹窗逐个显示进度，读完列出变动。

之后访问已登录的网站时会在后台顺手刷新；有东西快到期，或某个账户太久没读，AwardOwl 会提醒你。拉了新代码后，在 `chrome://extensions` 里点 AwardOwl 卡片上的刷新按钮。

## 支持的计划

| 计划 | AwardOwl 读取的内容 |
|:--|:--|
| **World of Hyatt** | 积分、会籍、免房券和升级券、今年的房晚和基础积分；积分过期日按 Account Activity 推算 |
| **Marriott Bonvoy** | 积分及过期日、会籍、免房券、今年的房晚 |
| **Hilton Honors** | 积分、会籍、免房券、房晚、入住次数和合格消费 |
| **IHG One Rewards** | 积分、会籍、免房券（预订和住宿截止日）、会籍房晚和合格积分 |
| **United MileagePlus** | 里程、Premier 会籍和 PQP / PQF、TravelBank、旅行额度、PlusPoints、United Club 通行证 |
| **Delta SkyMiles** | 里程、Medallion 会籍和 MQD、Companion Certificate、eCredit |
| **American AAdvantage** | 里程及过期日、会籍和 Loyalty Points、旅行额度 |
| **Alaska Atmos Rewards** | 积分、会籍和 Status Points、Wallet 余额、升级券、同伴票 |
| **Air Canada Aeroplan** | 积分、精英会籍和 SQC、eUpgrade 升舱券及到期日；积分过期日按 Activity 推算 |
| **Cathay Asia Miles** | Asia Miles 里程、会籍和 Status Points（网站不显示里程过期日） |
| **JAL Mileage Bank** | 里程及最早一批的过期日和数量（读 Mileage Statement）、FLY ON 会籍和 FLY ON Points |
| **Bilt Rewards** | 积分、会籍进度、Bilt Cash；积分过期日按最近活动推算 |
| **Chase Ultimate Rewards** | 每张卡的积分、Freedom 季度 5% 进度、Sapphire Preferred 的 Chase Travel 酒店额度 |
| **Discover**（在 Capital One） | 返现、本季 5% 进度和是否已激活 |
| **Bank of America** Customized Cash | 返现、3% 自选类别、本季合并消费 |
| **American Express** | 每月权益额度，比如 Brilliant 每月 $25 餐饮额度 |

兑换码、票号和完整卡号一律不保存。会员号只存后 5 位；航空和酒店的完整会员号只给卡片上的复制按钮用。

## 功能

### 所有会过期的东西，一张清单

弹窗顶部汇总 60 天内到期的券、额度和积分，一项一行，7 天内标红。点一行跳到对应账户卡片。近期没有到期项时，显示下一项是什么。工具栏角标统计同样的条目。

### 会籍进度一眼看清

每个账户用进度条显示今年的会籍进度，每档会籍一个刻度，旁边写资格年度还剩多久，下面写离下一档的差距：「升 Explorist 还差 18 晚，或 46,900 基础积分」。并排的小卡片是「或」，同一张卡片里叠着的进度条要同时满足（「+」），比如 United 的 PQP + PQF。不冲会籍的话，可以按账户关掉（见下）。

### 只显示你关心的

卡片的「…› 调整显示内容」里，点卡片的任意一部分就能关掉或打开：积分、各项余额、会籍进度、本季进度、券列表（点列表里的一行，切换的是它所属的那一部分）。每部分左侧有一个小勾，表示是否显示，卡片上的内容不会移动。关掉的部分在原位变淡，点「完成」后就不再出现在卡片、顶部汇总、工具栏数字和提醒里。只为关掉的部分打开的页面不再打开（Delta 关掉券列表后，也改在后台标签读取，不再弹到前台）；上次读到的内容会保留，重新打开马上就回来，标着「x 天前」，下次刷新后更新。默认全部显示。Chase、BofA、Discover 一个登录下的几张卡，在整组的「…」里一起调整，每张卡各管各的：比如 Freedom Flex 的 5% 进度条、Sapphire Preferred 的酒店额度。

<table>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/united-zh-dark.png">
        <img src="docs/images/united-zh-light.png" width="340" alt="United MileagePlus 卡片：里程、TravelBank 和 PlusPoints，只看 PQP 或 PQP 加 PQF 两条升级路径，以及带日期的额度">
      </picture>
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/united-masked-zh-dark.png">
        <img src="docs/images/united-masked-zh-light.png" width="340" alt="同一张卡片隐藏数字后：会员号、余额和金额变成灰色色块，会籍进度和日期保留">
      </picture>
    </td>
  </tr>
  <tr>
    <td align="center"><sub>升级路径、余额和带日期的额度</sub></td>
    <td align="center"><sub>同一张卡片，隐藏数字</sub></td>
  </tr>
</table>

### 分享前隐藏数字

点眼睛图标，隐藏能看出你是谁、有多少的东西：会员号、余额和美元金额。会籍、券名、日期和非美元的进度保留，截图照样看得懂。

### 基本不用手动刷新

- **访问时刷新**：打开已登录的网站，后台顺手刷新，每个账户每天一次。在「设置 › 自动刷新」关闭。
- **该刷新了**：某个账户 30 天（可设置）没读到，发一条通知。点它，登录，AwardOwl 自己读。
- **没登录？** 点卡片上的刷新图标，插件打开网站，最多等你 10 分钟登录，然后读取。

故意没有定时后台刷新：这些网站的登录几小时到几天就过期，定时打开的标签页基本只会碰到登录页。

### 一个浏览器，多个账户

一个网站同一时间只能登录一个账户，所以家里几个人的账户要轮流登录。AwardOwl 按会员号区分账户，读到新的就多一张卡。「…」›「登录另一个账户」会等你切换账户，然后加上。除非你自己删，插件从不删除任何记录。

### 不会漏的提醒

每 6 小时检查一次，默认在到期前 180、60、7 天提醒。Chrome 关着时错过的提醒，下次检查时补发，每档只发一次。设置里可以发一条测试通知，确认系统真的显示出来。

### 还有

- **中文和 English**，默认跟随 Chrome 的语言，也可以在「设置 › 外观」里选。
- 浅色、深色或跟随系统。
- 卡片顺序自己排：拖动手柄。
- 卡片多到一屏放不下时，标题栏下有一排图标，点一下跳到那张卡；七天内有东西到期的，图标上有红点。
- 标题栏的护照图标打开「护照」：每个账户历年的会籍（基础会籍不列），以及积分、会籍进度和各项余额随时间的变化图；读错的记录可以在图下的表格里删掉；某一年的会籍可以生成一张图片（不含会员号和数字）复制或保存。历史从装上 AwardOwl 后开始记。
- 全部数据可以备份成一个文件，换浏览器或重装后在「设置 › 数据」里恢复；浏览器里已经有账户的话会合并。
- 不含个人数据的调试日志，末尾附上读过的每一页的结构（只含标签，文字只留形状），网站改版时用来修解析。

## 隐私

数据都在你的浏览器里：AwardOwl 没有服务器，不往任何地方发送数据。它只读你打开的网站、只用 Chrome 让你授予的权限、只读你已登录的页面。读什么、存在哪、怎么删，见[隐私政策](PRIVACY.zh-CN.md)。

## 开发

```sh
npm install                      # 只装测试用的 jsdom：插件本身没有依赖
npm test                         # 全部测试（Node 20+，几秒钟）
python3 -m http.server 8765      # 然后打开 http://127.0.0.1:8765/dev/preview.html
python3 scripts/make-icons.py    # 重新生成图标
sh scripts/screenshots.sh        # 重新生成 docs/images（需要上面的服务器和 Chrome）
```

**预览。** [`dev/preview.html`](dev/preview.html) 用模拟的 `chrome.*`（[`dev/mock-chrome.js`](dev/mock-chrome.js)）加载真正的弹窗，账户是用真正的解析器从 `test/fixtures/` 里编造的页面读出来的。查询参数有 `?all=1`（所有网站）、`?sites=hyatt,united`、`?empty=1`、`&lang=en|zh`、`&theme=light|dark`、`&masked=1`、`?login=0`（全部没登录）、`?twohyatt=1` 等，完整列表在 `mock-chrome.js` 开头。

**一个网站怎么读。** 每个计划定义在它自己的 `src/lib/<计划>.js` 里、紧挨着解析器，由 [`src/lib/programs.js`](src/lib/programs.js) 汇总；它声明要打开哪些页面、等什么出现、点开哪些面板、怎么判断已登录。后台在后台标签页里打开它们（Bilt 和 Chase 在前台，依次进行；Delta 读券时也在前台），注入 [`src/page/read-page.js`](src/page/read-page.js)，把页面交给 `src/lib/<计划>.js` 的解析器。[`src/lib/capture-policy.js`](src/lib/capture-policy.js) 决定读到的结果怎么处理：保存、保留上次的列表，还是提示登录。每个解析器开头的注释写着它读什么、哪些地方对照真实页面核对过。

**测试**分几层：解析器对合成页面（`test/<计划>.test.js`）；jsdom 里跑 `readPage()`（`read-page-dom.test.js`）；选择器对真实页面结构，不含文字（`page-structure.test.js`、`test/fixtures/outlines/`）；在模拟的 Chrome 里跑整个后台（`background-*.test.js`、[`test-support/fake-chrome.js`](test-support/fake-chrome.js)）；jsdom 里渲染弹窗。每个测试都从全新安装开始，可以单独跑：`node --test --test-name-pattern="…" test/文件.test.js`。

**文字。** 界面文字在代码里用中文写，经 `t()`（[`src/lib/i18n.js`](src/lib/i18n.js)）从 [`src/lib/i18n-en.js`](src/lib/i18n-en.js) 取英文。有中文没英文时，`test/i18n.test.js` 会失败。

**网站改版时。** 刷新这个网站，再点「设置 › 诊断信息 › 复制」：日志末尾是这次读到的每一页的结构，是读完那一刻的样子，读没读成都有。对照解析器，把新的结构存进 `test/fixtures/outlines/`，再修。

<details>
<summary>项目结构</summary>

| 路径 | 作用 |
|:--|:--|
| `manifest.json` | MV3 配置；每个网站的权限都是可选的，开启时才申请 |
| `src/background.js`、`src/background/` | 后台：标签页和时限、存储、读取页面、一键抓取、访问时刷新、等待登录、通知、调试日志、弹窗请求 |
| `src/page/` | 在网站页面里运行的脚本：读取（`read-page.js`）和访问通知（`visit.js`） |
| `src/popup/` | 弹窗：入口 `popup.js`、共享状态 `ui.js`、每块界面一个 `views/*.js` |
| `src/lib/programs.js` | 计划清单，以及每个计划要声明什么 |
| `src/lib/<计划>.js` | 每个计划一个解析器 |
| `src/lib/`（其他） | 合并抓取结果、提醒、会籍、打码、日期、备份、多语言、调试日志的字段白名单 |
| `test/`、`test-support/` | 测试、合成的测试页面、模拟 Chrome、jsdom 工具、虚拟时钟 |
| `dev/` | 弹窗预览，以及在真浏览器里测 `readPage()` 的页面 |

</details>

## 已知限制

- 按 2026 年 11 月的页面写的；网站改版后解析可能失效，直到更新。还没对照真实账户核对过的页面，在对应解析器的注释里写明了。
- 每个网站同一时间只能登录一个账户，AwardOwl 读的就是当前登录的那个。
- 用页码翻页（1、2、3 / Next）的列表不会自动翻。
- Hyatt 和 Bilt 的积分过期日是按活动推算的；Hyatt 转赠奖励认不出来，也不知道你有没有 Hyatt 联名卡（有卡时积分不过期）。
- American Express 只读卡片选择器里当前选中的那张卡。

## 免责声明

AwardOwl 是个人学习和研究项目，与上面的任何计划或银行无关，也未获得它们的授权或认可。它只读取你已登录的页面，但确实会替你打开和读取这些网站，**无法保证不会触发网站风控，或导致账户被限制**，请自行判断风险。网站改版后读到的数字可能不准，一切以官网为准；没提醒或提醒错了造成的损失（比如积分或券过期），作者不承担责任。

## 许可证

[MIT](LICENSE)
