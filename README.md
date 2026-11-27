<div align="center">

<img src="icons/icon-128.png" width="96" alt="AwardOwl">

# AwardOwl

### Points never say goodbye. An owl keeps watch for you.

**Your hotel nights, airline miles and card credits, in one quiet popup.**<br>
Hyatt, Marriott, Hilton, IHG, United, Delta, American, Alaska, Aeroplan, Cathay, JAL, Bilt, Chase, Discover, Bank of America and American Express:<br>
read from the pages you're already signed in to, kept only in your browser, and a reminder before anything expires.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-111111?logo=googlechrome&logoColor=white)
![Chrome 123+](https://img.shields.io/badge/Chrome-123%2B-111111)
![Local only](https://img.shields.io/badge/data-stays%20in%20your%20browser-111111)
![License MIT](https://img.shields.io/badge/license-MIT-111111)

**[Quick start](#quick-start)** &nbsp;·&nbsp; **[Programs](#supported-programs)** &nbsp;·&nbsp; **[Features](#what-it-does)** &nbsp;·&nbsp; **[Development](#development)** &nbsp;·&nbsp; **[Privacy](#privacy)** &nbsp;·&nbsp; **English** · [简体中文](README.zh-CN.md)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-en-dark.png">
  <img src="docs/images/hero-en-light.png" width="420" alt="The AwardOwl popup: six items expiring soon, an Amex dining credit's progress, and a World of Hyatt card with its points, tier progress and free night awards">
</picture>

</div>

<br>

## Is AwardOwl for you?

- You hold points, certificates and statement credits across several hotels, airlines and cards, and some of them quietly expire.
- You'd rather not hand your logins to a third-party service to keep track of them.
- You want one list that says what runs out first, and a nudge a few days before it does.

AwardOwl is a Chrome extension that runs entirely on your computer. It opens the account pages you're already signed in to, reads what they show, and keeps the result in `chrome.storage.local`. There is no server, no account and no analytics.

**Not for you if** you want a phone app, a cloud dashboard shared across devices, or anything that books, transfers or redeems on your behalf: AwardOwl only reads.

## Quick start

**1 · Load the extension.** AwardOwl isn't on the Chrome Web Store yet.

```text
chrome://extensions  →  turn on Developer mode  →  Load unpacked  →  pick this folder (the one with manifest.json)
```

**2 · Choose your sites and sign in.** Pin AwardOwl to the toolbar and open it. The **Get started** card lists every program: switch on the ones you use, then sign in to those sites in Chrome as you normally would.

**3 · Refresh.** Click **Start** (later, the blue refresh icon at the top right). Chrome asks once for permission to read the sites you chose. Each site gets up to a minute; you'll see progress per site, then what changed.

After that, visiting a signed-in site refreshes it in the background, and AwardOwl reminds you when something is about to expire or hasn't been read for a while. To update after pulling new code, click the reload icon on AwardOwl's card in `chrome://extensions`.

## Supported programs

| Program | What AwardOwl reads |
|:--|:--|
| **World of Hyatt** | Points, tier, free night and upgrade awards, nights and base points this year; points expiry inferred from Account Activity |
| **Marriott Bonvoy** | Points and their expiry, tier, Free Night Awards, nights this year |
| **Hilton Honors** | Points, tier, free night rewards, nights, stays and eligible spend |
| **IHG One Rewards** | Points, tier, free nights (book-by and stay-by), qualifying nights and points |
| **United MileagePlus** | Miles, Premier status and PQP / PQF, TravelBank, travel credits, PlusPoints, United Club passes |
| **Delta SkyMiles** | Miles, Medallion status and MQD, Companion Certificates, eCredits |
| **American AAdvantage** | Miles and their expiry, status and Loyalty Points, trip and flight credits |
| **Alaska Atmos Rewards** | Points, status and Status Points, Wallet funds, upgrades, companion fares |
| **Air Canada Aeroplan** | Points, Elite status and SQC, eUpgrade credits and their expiry; points expiry inferred from Activity |
| **Cathay Asia Miles** | Asia Miles, status and Status Points (the site shows no miles expiry) |
| **JAL Mileage Bank** | Miles and the earliest batch's expiry (from Mileage Statement), FLY ON status and FLY ON Points |
| **Bilt Rewards** | Points, status progress, Bilt Cash; points expiry inferred from recent activity |
| **Chase Ultimate Rewards** | Points per card, Freedom quarterly 5% progress, Sapphire Preferred's Chase Travel hotel credit |
| **Discover** (on Capital One) | Cash back, this quarter's 5% progress and whether it's activated |
| **Bank of America** Customized Cash | Cash rewards, 3% choice category, this quarter's combined spending |
| **American Express** | Monthly benefit credits, e.g. a Brilliant's $25 dining credit |

AwardOwl never keeps redemption codes, ticket numbers or full card numbers. Member numbers are kept as their last five digits; an airline or hotel's whole member number is kept only for the card's copy button.

## What it does

### Everything that expires, in one list

The top of the popup sums up what expires in the next 60 days: awards, credits and points, one line each, red within a week. Click a line to jump to its account card. When nothing is close, it names the next thing to expire. The toolbar badge counts the same items.

### Tier progress at a glance

Each account shows this year's qualifying progress as bars with a tick per tier, the time left in the qualifying year, and the gap to the next tier: *"To Explorist: 18 nights, or 46,900 Base Points to go"*. Side-by-side cards are alternatives (**or**); bars stacked in one card must all be met (**+**), like United's PQP + PQF. If you aren't chasing status, turn it off for that account (see below).

### Show only what you care about

A card's **… › Choose what to show** lets you click any part of the card to turn it off or on: points, each balance, status progress, a quarter's progress, the award list (a row in it turns the part it belongs to). A small check at the part's left shows which are on, and nothing on the card moves. What you turn off stays in its place, faded, until you click **Done**; then it's off the card, the summary, the toolbar count and reminders. A page read only for what you turned off isn't opened at all (Delta, with its certificates off, is then read in a background tab instead of one in front); what it showed last is kept, so turning the part back on shows it at once, marked as old until the next refresh. Everything is shown until you turn it off. A Chase, BofA or Discover sign-in's cards are chosen together from the group's **…**, each card on its own: a Freedom Flex's 5% bar, a Sapphire Preferred's hotel credit.

<table>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/united-en-dark.png">
        <img src="docs/images/united-en-light.png" width="340" alt="A United MileagePlus card: miles, TravelBank and PlusPoints, Premier progress as PQP-only or PQP plus PQF, and dated credits">
      </picture>
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/united-masked-en-dark.png">
        <img src="docs/images/united-masked-en-light.png" width="340" alt="The same card with numbers hidden: member number, balances and dollar amounts replaced by grey bars, tier progress and dates kept">
      </picture>
    </td>
  </tr>
  <tr>
    <td align="center"><sub>Status paths, balances and dated credits</sub></td>
    <td align="center"><sub>The same card with numbers hidden</sub></td>
  </tr>
</table>

### Hide numbers before you share

The eye icon hides what says who you are and what you hold: member numbers, balances and dollar amounts. Tiers, award names, dates and non-dollar progress stay, so a screenshot still makes sense.

### Refreshes itself, mostly

- **On visit:** opening a signed-in site refreshes it in the background, once a day per account. Turn it off in **Settings › Automatic refresh**.
- **Time to refresh:** an account not read for 30 days (you choose the number) gets a notification. Click it, sign in, and AwardOwl reads the site by itself.
- **Signed out?** The card's refresh icon opens the site, waits up to ten minutes for you to sign in, then reads it.

There is deliberately no timed background refresh: these sign-ins last hours to days, so a tab opened on a timer would mostly meet a sign-in page.

### Several accounts, one browser

A site is signed in to one account at a time, so for a household you take turns. AwardOwl tells accounts apart by member number and adds a card for each one it meets. **…  › Sign in to another account** waits for you to switch, then adds it. Nothing is ever deleted unless you delete it.

### Reminders that catch up

Every six hours AwardOwl checks what's due, at 180, 60 and 7 days before by default. A reminder missed while Chrome was closed comes the next time it runs, and each one comes only once. A test notification in settings checks that your system actually shows them.

### And also

- **English and 中文**, following Chrome's language unless you pick one in **Settings › Appearance**.
- Light, dark or system appearance.
- Your own card order: drag a card's handle.
- With more cards than fit on one screen, a row of their icons under the title bar goes to each one; a red dot marks a card with something expiring within 7 days.
- The passport icon in the title bar opens the **Passport**: each account's years of status (base membership left out), and charts of points, status progress and balances over time; a value read wrong can be deleted in the table under its chart, and a year's status makes an image to copy or save (no member numbers or balances in it). History is kept from when AwardOwl was installed.
- Back up everything to a file and restore it in another browser or after reinstalling (Settings › Data); into a browser that already has accounts, the two are merged.
- A debug log with no personal data, ending with the structure of each page read (tags only, text reduced to its shape), to help fix a parser when a site changes.

## Privacy

Everything stays in your browser: AwardOwl has no server and sends nothing anywhere. It reads only the sites you switch on, only with the permission Chrome asks you for, and only pages you're signed in to. What it reads, where it's kept and how to delete it is in the [privacy policy](PRIVACY.md).

## Development

```sh
npm install                      # jsdom, for the tests only: the extension has no dependencies
npm test                         # every test (Node 20+, a few seconds)
python3 -m http.server 8765      # then open http://127.0.0.1:8765/dev/preview.html
python3 scripts/make-icons.py    # regenerate the icons
sh scripts/screenshots.sh        # regenerate docs/images (needs the server above and Chrome)
```

**Preview.** [`dev/preview.html`](dev/preview.html) loads the real popup over a fake `chrome.*` ([`dev/mock-chrome.js`](dev/mock-chrome.js)) and made-up accounts parsed from `test/fixtures/` by the real parsers. Query options include `?all=1` (every site), `?sites=hyatt,united`, `?empty=1`, `&lang=en|zh`, `&theme=light|dark`, `&masked=1`, `?login=0` (signed out everywhere) and `?twohyatt=1`; the top of `mock-chrome.js` lists them all.

**How a site is read.** Each program, defined next to its parser in `src/lib/<program>.js` and listed in [`src/lib/programs.js`](src/lib/programs.js), declares the pages to open, what to wait for, which panels to open and how to tell it's signed in. The worker opens them in a background tab (Bilt and Chase in front, one at a time, and Delta while its certificates are read), injects [`src/page/read-page.js`](src/page/read-page.js), and hands the page to that program's parser in `src/lib/<program>.js`. [`src/lib/capture-policy.js`](src/lib/capture-policy.js) decides what a read means: save, keep the last list, or ask to sign in. Each parser's header says what it reads and what was checked against the live site.

**Tests** come in layers: parsers against synthetic pages (`test/<program>.test.js`), `readPage()` in jsdom (`read-page-dom.test.js`), selectors against real page outlines with no text (`page-structure.test.js`, `test/fixtures/outlines/`), the whole worker over a fake Chrome (`background-*.test.js`, [`test-support/fake-chrome.js`](test-support/fake-chrome.js)), and the popup in jsdom. Each test starts from a fresh install, so any one runs alone: `node --test --test-name-pattern="…" test/file.test.js`.

**Text.** The interface is written in Chinese and translated through `t()` ([`src/lib/i18n.js`](src/lib/i18n.js)) from [`src/lib/i18n-en.js`](src/lib/i18n-en.js). `test/i18n.test.js` fails when a Chinese string has no English.

**When a site changes.** Refresh the site, then **Settings › Diagnostics › Copy**: the log ends with the structure of each page the read reached, as it was right after the read, read or not. Compare it with the parser, add the new outline under `test/fixtures/outlines/`, and fix.

<details>
<summary>Project layout</summary>

| Path | What it is |
|:--|:--|
| `manifest.json` | MV3 manifest; each site's permission is optional, asked for when you switch it on |
| `src/background.js`, `src/background/` | Service worker: tabs and deadlines, storage, reading pages, one-click runs, refresh on visit, sign-in waits, notifications, the debug log, popup requests |
| `src/page/` | Scripts that run in the site's page: the reader (`read-page.js`) and the visit notifier (`visit.js`) |
| `src/popup/` | The popup: `popup.js`, shared state in `ui.js`, one `views/*.js` per part |
| `src/lib/programs.js` | The list of programs and what each one declares |
| `src/lib/<program>.js` | One parser per program |
| `src/lib/` (others) | Merging reads, reminders, tiers, masking, dates, backup, i18n, the debug log's whitelist |
| `test/`, `test-support/` | Tests, synthetic fixture pages, fake Chrome, jsdom helpers, a virtual clock |
| `dev/` | The popup preview and browser pages that test `readPage()` |

</details>

## Known limitations

- Pages are read as they looked in November 2026; a site redesign can break a parser until it's updated. Pages not yet checked against a live account say so in their parser's comments.
- Only one account per site is signed in at a time, and AwardOwl reads whichever that is.
- Lists paged with numbered pages (1, 2, 3 / Next) aren't followed.
- Hyatt's and Bilt's points expiry is inferred from activity; Hyatt award gifting isn't recognized, and a Hyatt credit card (which keeps points from expiring) isn't known.
- American Express reads only the card picked in its card switcher.

## Disclaimer

AwardOwl is a personal study and research project. It is not affiliated with, endorsed by or authorized by any of the programs or banks above. It reads only pages you're signed in to, but it does open and read those sites for you, and **it can't promise a site's risk checks won't flag that, or that an account won't be limited**: judge the risk yourself. Figures may be wrong after a site changes; the program's own site is always right, and the author is not responsible for anything that expires unnoticed.

## License

[MIT](LICENSE)
