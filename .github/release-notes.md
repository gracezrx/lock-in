A focus coach for your Mac. It notices when you drift, nudges, talks and then yells you back to work, and your friends can bomb your distractions.

**[Download Lock-In-mac-arm64.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-mac-arm64.zip)** for Apple silicon Macs (M1 or later), macOS 13+.

Optional: **[Lock-In-Extended.zip](https://github.com/gracezrx/lock-in/releases/latest/download/Lock-In-Extended.zip)**, the Chrome extension (Chrome, Arc, Brave, Edge). It's a separate download: setup walks you through adding it.

### Install
1. Open the zip and drag **Lock In** into Applications.
2. Open it. Lock In isn't signed with an Apple Developer ID yet, so macOS says it can't check it for malware: click **Done**, then go to *System Settings → Privacy & Security*, scroll down and click **Open Anyway**. (Or run `xattr -cr "/Applications/Lock In.app"` once in Terminal.)
3. Setup takes a few minutes and walks you through everything: your goals, today's to-dos, what distracts you, your coach (and its Claude and ElevenLabs keys, with where to get them), whether to share usage data, then the menu bar padlock, Accessibility, the microphone, the Chrome extension and your calendar.

### In this version
- **Clearer Google Sheets steps.** Where Extensions → Apps Script is, the gear to find "Web app", what to click when Google says it hasn't verified the script, and what to do if the menu is hidden, the file is an .xlsx in Drive, or a school account blocks it. An *Open my sheet* button takes you straight there.
- From 0.5.3: *Where do you write your to-dos?* (Lock In, your spreadsheet, another app) and *where should they be kept?* (just Lock In, a Google Sheet, an Excel file), on the To-dos page and in setup.
- From 0.5.2: your Lock In list joins the sheet when you connect one, and the page says plainly when Lock In can only read a sheet or is waiting to write to it.

From 0.5.1: a team in one Google Sheet (a tab each, one team link), things you tell the coach go in as ticked rows, and locked-in minutes counted once and kept fresh.

From 0.5.0: the Lock In list in a spreadsheet tab (Google Sheets, Excel, Numbers, CSV), *Today's numbers* and *Share my to-dos* for crews, and clearer voice errors when your ElevenLabs credits run out.

*Using the Google connector from before? Paste the new script over the old one and deploy a new version (the setup screen shows how).*

Intel Mac? Build it from source (see the README).
