A focus coach for your Mac. It notices when you drift, nudges, talks and then yells you back to work, and your friends can bomb your distractions.

**[Download Lock-In-mac-arm64.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-mac-arm64.zip)** for Apple silicon Macs (M1 or later), macOS 13+.

Optional: **[Lock-In-Extended.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-Extended.zip)**, the Chrome extension (Chrome, Arc, Brave, Edge). It's a separate download: setup walks you through adding it.

### Install
1. Open the zip and drag **Lock In** into Applications.
2. Open it. Lock In isn't signed with an Apple Developer ID yet, so macOS says it can't check it for malware: click **Done**, then go to *System Settings → Privacy & Security*, scroll down and click **Open Anyway**. (Or run `xattr -cr "/Applications/Lock In.app"` once in Terminal.)
3. Setup takes a few minutes and walks you through everything: your goals, today's to-dos, what distracts you, your coach (and its Claude and ElevenLabs keys, with where to get them), whether to share usage data, then the menu bar padlock, Accessibility, the microphone, the Chrome extension and your calendar.

### In this version
- **Adding and ticking off to-dos is instant with a Google Sheet.** It used to wait for three trips to Google (several seconds) before the list moved. Now the list changes at once and the sheet catches up in the background, and anything you add while it does is kept.
- **Friends see you, and bombs land.** ntfy.sh, the free relay crews use, allows 250 messages a day for everyone on one Wi-Fi, and a team of five in one office used to need more than twice that. Then everyone looked offline and bombs went nowhere. Lock In now sends less than half as much, checks what's left of the day and sends even less when it runs low, and waits instead of retrying every few seconds when the relay says no. The Friends page says when your Wi-Fi is running low.
- **A connection that died while your Mac slept is noticed and replaced** within two minutes, so friends' statuses and bombs keep arriving. Bombs and "last seen" go by the relay's clock, so a Mac with its clock off still gets hit.
- **Lock In sees which site you're on again.** It stopped asking your browser for the open tab after a few misses, until you restarted it, and with the extension in Chrome it read Safari's or Edge's tab as Chrome's. So distractions slipped by.
- From 0.5.4: clearer Google Sheets steps. From 0.5.3: *Where do you write your to-dos?* and *where should they be kept?* on the To-dos page and in setup. From 0.5.2: your Lock In list joins the sheet when you connect one.

From 0.5.1: a team in one Google Sheet (a tab each, one team link), things you tell the coach go in as ticked rows, and locked-in minutes counted once and kept fresh.

From 0.5.0: the Lock In list in a spreadsheet tab (Google Sheets, Excel, Numbers, CSV), *Today's numbers* and *Share my to-dos* for crews, and clearer voice errors when your ElevenLabs credits run out.

*Using the Google connector from before? Paste the new script over the old one and deploy a new version (the setup screen shows how).*

Intel Mac? Build it from source (see the README).
