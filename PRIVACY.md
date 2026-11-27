# AwardOwl Privacy Policy

**English** · [简体中文](PRIVACY.zh-CN.md)

Effective date: November 24, 2026

AwardOwl is a Chrome extension that runs only on your own computer. It reads the frequent flyer, hotel and credit card rewards pages you are signed in to, sums up your points, awards, credits and expiry dates in its popup, and reminds you before they expire.

**In short: your data stays in your browser. AwardOwl has no server, collects no analytics, and sends no data to its author or anyone else.**

## What it reads

AwardOwl reads only the sites you allow, and only the account pages you are signed in to:

| Site | Permission |
| --- | --- |
| World of Hyatt | `*.hyatt.com` |
| Marriott Bonvoy | `*.marriott.com` |
| Hilton Honors | `*.hilton.com` |
| IHG One Rewards | `*.ihg.com` |
| United MileagePlus | `www.united.com` |
| Delta SkyMiles | `www.delta.com` |
| American Airlines AAdvantage | `www.aa.com` |
| Alaska Airlines Atmos Rewards | `www.alaskaair.com` |
| Air Canada Aeroplan | `www.aircanada.com` |
| Cathay Asia Miles | `www.cathaypacific.com` |
| JAL Mileage Bank | `www.jal.co.jp`, `www121.jal.co.jp`, `jallogin.jal.co.jp` (sign-in only, passed through) |
| Bilt Rewards | `www.bilt.com` |
| Chase | `ultimaterewardspoints.chase.com`, `secure.chase.com` |
| Discover (managed on Capital One's site) | `myaccounts.capitalone.com` |
| Bank of America | `secure.bankofamerica.com` |
| American Express | `global.americanexpress.com` |

Each site's permission takes effect only after you accept it in Chrome's permission prompt. It is asked for only for the sites you switch on in settings, and you can take it back at any time.

What is read from those pages and kept:

- **Member numbers**: to tell your accounts apart. Usually only the last 4–5 digits are kept. When an airline or hotel page shows the whole member number, a copy of it is kept only for the card's "Copy the whole member number" button; the card itself still shows only the ending.
- **Bank cards**: the card's name and the last 4–5 digits of its number. Full card numbers are never kept.
- **Account status**: tier, points or miles balance, points expiry, tier progress (nights, qualifying points, qualifying spend and the like).
- **Awards and credits**: free night and upgrade awards, travel credits, card benefit credits and quarterly cash back progress, with their names, amounts or counts, and expiry dates.
- **Activity**: only dates and points changes, to estimate when points expire for inactivity.

**Never kept**: passwords, full card numbers, payment card details, redemption codes, ticket numbers, certificate and travel credit numbers, names, dates of birth, phone numbers, email addresses and postal addresses. AwardOwl never fills in or submits anything on a site; the only things it clicks are buttons that expand or switch what is shown, such as "Show more" or picking a card.

## How it reads

- **Refreshing every site, or a card's refresh icon**: AwardOwl opens the site's account pages in a background tab (a few sites in a foreground tab), reads them and closes the tab.
- **Refresh on visit** (on by default; can be turned off in settings): when you open an account page of an allowed site yourself, AwardOwl reads the page you are looking at without clicking anything; a site not yet read in full that day is read in full in a background tab.
- Some sites keep data in the site's own interfaces. AwardOwl requests that data from within the page, from **that same site**: the request carries your sign-in on that site and goes only to the site itself.

AwardOwl does not read other sites you browse, and does not record your browsing history.

## Where it is kept

All data is kept in Chrome on this computer and is not synced to other devices:

- **`chrome.storage.local`**:
  - account records
  - each account's history: the points, status, status progress and balances each read showed, reads showing the same value kept as one stretch; deleted with the account
  - settings (including the interface language)
  - each site's last refresh status
  - which reminders have been sent
  - the sites whose permission you took back
  - the debug log: kept for 7 days, it records how reads went and how long they took, never member numbers, balances or the like
  - the latest structure of each page read: tags and a few attributes only, none of the page's text, about 3 million characters at most in all
- **`chrome.storage.session`**: refresh progress and the last refresh's result. Cleared when the browser closes.
- **The popup's own local storage**: the card order, the appearance theme, the "Hide numbers" switch, and whether you were asked about notifications.

## Who it goes to

- AwardOwl has no server; its author can't see any of your data.
- No usage statistics, crash reports or analytics are collected.
- No data is sold, rented or shared, or used for advertising or credit decisions.
- No remote code is loaded or run.
- The only network requests are the ones described above, to the allowed sites themselves. Site icons come from Chrome's local cache, with no network request.

## What leaves AwardOwl only when you do it

- **Export a backup**: the file is saved where you choose. It holds all your account data, whole member numbers and balances included: keep it safe.
- **Copy the debug log**: it goes to your clipboard; you decide whom to send it to. The debug log has no member numbers, balances or amounts.
- **Copy the whole member number**: the number goes to your clipboard.
- **Notifications**: shown on this computer by Chrome; they can be turned off in settings.

## Permissions

| Permission | What it is for |
| --- | --- |
| Each site's permission (optional, one by one) | Opening and reading the account pages you are signed in to |
| `scripting` | Running the reading script in those account pages |
| `storage` | Keeping account data and settings on this computer |
| `alarms` | Checking for reminders on a schedule; after you go to a site to sign in, reading it once you have |
| `notifications` | Reminding you when awards, points or credits are about to expire |
| `downloads` | Saving export files to your computer |
| `favicon` | Showing site icons (from Chrome's local cache) |

## Deleting data

- A card's **…** › **Delete this record**: deletes one account.
- **Settings** › **Delete all data**: deletes every account, read summary, setting, the debug log, page structures and the card order. The interface language is kept.
- **Settings** › Diagnostics › **Clear**: clears only the debug log and page structures.
- **Permission to read**, at the bottom of **Settings › Sites**: takes back the sites' permission; AwardOwl no longer reads them.
- Uninstalling the extension: Chrome deletes everything AwardOwl has saved.

## Changes

If these practices change, this policy will be updated along with the effective date above.
