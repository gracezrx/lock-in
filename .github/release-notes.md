A focus coach for your Mac. It notices when you drift, nudges, talks and then yells you back to work, and your friends can bomb your distractions.

**[Download Lock-In-mac-arm64.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-mac-arm64.zip)** for Apple silicon Macs (M1 or later), macOS 13+.

Optional: **[Lock-In-Extended.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-Extended.zip)**, the Chrome extension (Chrome, Arc, Brave, Edge). It's a separate download: setup walks you through adding it.

### Install
1. Open the zip and drag **Lock In** into Applications.
2. Open it. Lock In isn't signed with an Apple Developer ID yet, so macOS says it can't check it for malware: click **Done**, then go to *System Settings → Privacy & Security*, scroll down and click **Open Anyway**. (Or run `xattr -cr "/Applications/Lock In.app"` once in Terminal.)
3. Setup takes a few minutes and walks you through everything: your goals, today's to-dos, what distracts you, your coach (and its Claude and ElevenLabs keys, with where to get them), whether to share usage data, then the menu bar padlock, Accessibility, the microphone, the Chrome extension and your calendar.

### In this version
- **Your Lock In list and your spreadsheet are one list now, for real.** When a sheet is connected, the to-dos already in your Lock In list go into it (once), whichever tab you use, not only a new Lock In tab. Before, they stayed behind in Lock In, out of sight.
- **No more "Synced" when it isn't.** The To-dos page says plainly when Lock In can read your sheet but not write to it (a shared Google link), or when it's waiting (the file is open in Excel), and how many to-dos are waiting to go in. The menu bar says so too.
- In a shared tracker with an "assigned to" column, to-dos you add from Lock In are assigned to you.
- Stopping the sheet brings all your open to-dos back into the Lock In list, whichever tab it was.

From 0.5.1: a team in one Google Sheet (a tab each, one team link), things you tell the coach go in as ticked rows, and locked-in minutes counted once and kept fresh.

From 0.5.0: the Lock In list in a spreadsheet tab (Google Sheets, Excel, Numbers, CSV), *Today's numbers* and *Share my to-dos* for crews, and clearer voice errors when your ElevenLabs credits run out.

*Using the Google connector from before? Paste the new script over the old one and deploy a new version (the setup screen shows how).*

Intel Mac? Build it from source (see the README).
