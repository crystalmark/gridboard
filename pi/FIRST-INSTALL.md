# First install: checklist

The order to try things in, what should happen, and what to note down if it does not. First run on a real Pi 4 on
22 December 2026 (Raspberry Pi OS Trixie, Touch Display 2). Ticked items were seen working then; the rest are still to
do, and those marked **(untested)** are the ones most likely to need a fix.

Fixed that day, all in the installer or the display now:

- Raspberry Pi OS (Trixie) comes without a browser, so only the desktop appeared: the installer adds Chromium.
- The Pi renamed itself `gridboard-2.local` after a restart: its name is now announced over IPv4 only.
- A "Choose password for new keyring" box and the desktop's own keyboard covered the display: both are off.
- Long station names were cut off on the departure board: now shortened ("LONDON KINGS X").
- The Generators map had no clear way back from a zoom: "Show all Britain" appears while it is zoomed in.

## 1. The card

- [x] Raspberry Pi Imager: **Raspberry Pi OS (64-bit) with desktop**, Bookworm or later. Let it verify.
- [x] In the Imager's settings: the name `gridboard`, a user name and password, your wifi, wifi country GB, SSH on.
      If you paste your Mac's public key there, the installer switches password login off straight away.
- [x] A good card from a known maker, high-endurance if you have one. Two cards of one make each started once, then
      failed at the next restart with **seven green flashes** (it cannot find the system on the card), and a second Pi
      did the same. A SanDisk card worked at once. Seven flashes: change the make of card.
- [x] Restart once from the desktop before installing: that is the step a bad card fails.

## 2. Hardware

- [x] Display cable and power lead seated before first power-on, with the Pi unplugged. Use the official 5 V 3 A supply.
      Ribbon: the Pi's `DISPLAY` socket, contacts facing the USB ports; at the display, contacts facing away from it.
      A loose twist in the ribbon is fine if both ends are right. Power lead: red on pin 2, black on pin 6.
- [x] `vcgencmd get_throttled` says `throttled=0x0`: the power supply is keeping up.
- [x] First boot reaches the desktop **by itself** (auto-login). If it stops at a login screen:
      `sudo raspi-config` → System → Boot / Auto Login → Desktop Autologin.
- [x] The desktop is on the touch display and touch moves the pointer.

## 3. Install

If the Pi was not named `gridboard` in the Imager, the first push goes to its first name or address.

- [x] From the Mac, in the repository: `pi/push.sh <user>@gridboard.local` (or `<user>@<ip address>`).
      If ssh says the host's identification has changed, the card was rewritten: `ssh-keygen -R gridboard.local`.
- [x] Watch for these in the output:
  - [x] Node 22 installs from NodeSource and `npm ci` finishes.
  - [x] "Installed. Reboot to start the display", then the display address and key. Write the key down.
  - [x] Any `NOTE:` lines (password login still on; `fsck.repair=yes` missing). Copy them to me.
- [x] `sudo reboot`
- [x] Afterwards `ping gridboard.local` answers. If not, try `gridboard-2.local` and tell me.

If it stops early, send me the last 30 lines.

## 4. First start

- [x] The browser opens full screen without a keyboard or mouse. Trains may show for a few seconds, then the
      **setup screen**.
      If the desktop shows instead: `cat ~/.config/labwc/autostart` and `echo $XDG_SESSION_TYPE $XDG_CURRENT_DESKTOP`.
- [x] The picture is the right way up, in landscape. If not: `wlr-randr` and send me the output
      (the code assumes the panel is called `DSI-1`).
- [ ] Wifi: shows a tick already if the Imager set it. Try it from nothing after the gift reset (section 12): your network
      is listed, the on-screen keyboard works, it joins. **(untested)**
- [x] The two rail logins can be sent from the Mac instead of typed: copy the Marketplace "Consumer key" (not the
      secret), then `pi/send-logins.sh rail`; and `pi/send-logins.sh nr` for the Network Rail login saved on the Mac.
      The setup screen does not notice: tap "Skip for now" and nothing is lost.
- [x] Rail Data Marketplace key: subscribe to "Live Departure Board" (free, not the Staff Version) for a key.
      Skip this step if it has not come through. The departure board is then made from the timetable, using the
      Network Rail login below.
      If you have it: "Key accepted. Departures are now live."
- [x] Network Rail login accepted: "Signed in. The train map is now live." Check "VSTP" is ticked on that account.
- [ ] "All set" shows the address and key. Without the Marketplace key, its departures line reads
      "from the timetable · rail key adds platform changes".

## 5. The screens

- [ ] Grid, Power, Trains, Steam each show live data.
- [x] The departure board shows sample trains, with a "SAMPLE" badge, until the Marketplace key is accepted. It then
      says plain "Departures", with "Powered by National Rail Enquiries" at the foot of the screen.
- [x] The timetable downloads after the Network Rail login is accepted: within about four minutes on the Pi, counting
      a first try that failed and the automatic second one. 59,905 trains, 128 specials.
- [ ] Without the Marketplace key: the badge goes once the timetable is in, and beside the station name it says "Departures · timetable + live delays".
      "timetable only" means the live feed is not connected: wait two minutes, then send me the log.
- [ ] Compare the next few trains with nationalrail.co.uk for the same station: times, destinations, platforms, and
      a late one if there is one. A platform changed on the day will differ; the timetable cannot know.
- [ ] If you see a cancelled train on nationalrail.co.uk, check it says CANCELLED here. **(never seen live)**
- [ ] Long names are whole on the board: "LONDON KINGS X", "MANCHESTER PICC", "B'FORD FORSTER SQ".
- [x] Train dots appear on the map within about two minutes of the Network Rail login.
- [x] **Buttons that change things work**: tap ◐ and the theme changes. If a sheet says "Not changed",
      tell me: that is the check that a tap came from the display's own screen, and it needs adjusting for the
      Pi's browser. Nothing else in section 5 or 6 will work until it does.
- [ ] ⚙ opens Settings. A screen picked from the menu stays, after a restart too; Show → Take turns switches by itself.
- [x] Turn ↻: the picture turns **and touch still lands where you tap**. Try all four turns.
- [ ] Text → Large: labels grow, the departure board stays whole. Try it in portrait too.
- [ ] Power, Generators: tap a generator, then "Show all Britain". The details close and the whole country is back.
- [ ] Tap a station on the train map, tap a departure, confirm Follow. "Stop following" returns to what was showing.
- [ ] Hold a finger still on the screen for two seconds: no browser menu appears. **(untested)**
- [ ] Hold the clock for three seconds: setup opens again. Back out with Carry on.

## 6. Memory and timetables

About ten minutes after the Network Rail login is accepted, over SSH:

- [x] `ps -o rss= -p $(systemctl show gridboard -p MainPID --value)` → well under 800000. It was about 260000 (260 MB)
      with the timetable in. (`systemctl status` shows no memory figure: Raspberry Pi OS has memory accounting off,
      so the service's 800M limit is not enforced there.)
- [x] `journalctl -u gridboard -n 40 --no-pager` → no repeating errors.
- [x] `free -m` → no swap in use.

## 7. Claude on the Mac

- [ ] In a browser on the Mac: `http://gridboard.local:3002/extension` downloads `gridboard.mcpb`.
- [ ] Remove the copy installed earlier (it pointed at `localhost`), install this one, enter the key.
- [ ] "What is the display showing?" → an answer **with a photograph of the screen**. **(untested: needs `grim`)**
- [ ] "Light theme" → the display changes within ten seconds. "Undo that" → it changes back.
- [ ] Power, then Globe: does it turn smoothly? Tap Europe, then a country: does the zoom look right? Does the Pi stay cool?
- [ ] Power, Globe, Europe, then Britain: the zoom should end with Britain in place and Generators fade in over it,
      with no jump, flash or stutter. **(only tested on a Mac)**
- [ ] "Add a screen showing the time in large figures" → it appears as a tab; the preview reports no errors.
      Then change it once more: the screen must show the second version. **(a fault I fixed blind)**
- [ ] Switch the display off at the wall, restart Claude Desktop, ask "is the display on?" →
      a plain answer about checking power and wifi, not an error. Switch back on.
- [ ] Do the display's tools appear in Claude Desktop's Code tab as well as Chat? Note the answer either way.

## 8. Allow this computer (do this before the gift reset)

- [ ] Ask Claude: "I want to change the display's own program." → the display asks "Allow … to log in?"
- [ ] Tap Allow. **(untested: the service must be able to write `~/.ssh/authorized_keys`)**
- [ ] Claude can then log in. Have it run `sudo -n true && echo ok` to confirm sudo needs no password.
- [ ] ⚙ lists the computer. Remove needs two taps.
- [ ] Run `sudo ~/gridboard-src/pi/install.sh` once more: with a key now in place it switches password login off.

## 9. The way back

- [ ] ⚙ shows a Restore button.
- [ ] Break it on purpose: `echo 'throw new Error("test")' | sudo tee -a /opt/gridboard/server/server.js`
      then `sudo systemctl restart gridboard`.
      Within about a minute the display should put the saved program back by itself. **(untested)**
- [ ] `sudo gridboard-restore --list` shows the broken copy kept aside.

## 10. Night dimming

- [x] `ls /sys/class/backlight/` lists a panel, and `ls -l /sys/class/backlight/*/brightness` shows group `video`
      with write permission. Send me the output if not.
- [ ] Ask Claude: "dim the screen from now until 6:30" (or set the hours to cover now).
      **(untested)** The backlight itself drops. If only the picture darkens and the panel still glows, tell me.
- [ ] ⚙ → Night → Screen off: the panel goes dark. One touch wakes it and presses nothing.
- [ ] Put the hours back: "night dimming from 22:30 to 06:30 at 25%".

## 11. Power and recovery

- [ ] Pull the plug while it is running, three times, a minute apart. Each time it comes back to the display with
      its settings intact.
- [ ] Unplug your router for a minute: setup does **not** appear for a short gap; after about half a minute it
      does, and it goes away by itself when wifi returns.
- [ ] **(untested)** Crash the page: `pkill -f -- '--type=renderer'`. The screen shows the browser's own error
      page; within about four minutes the watchdog should close the browser and start it again.

## 12. Before it is wrapped

- [ ] Set its home first: ask Claude for Skipton station, the home postcode and the steam watch place.
- [ ] Delete any test views. Take a card image now if you want one with your wifi on it.
- [ ] Decide about your own access. The reset forgets every allowed computer and switches password login off;
      add `--keep-keys` to keep your Mac allowed in.
- [ ] `sudo /opt/gridboard/pi/reset-for-gift.sh`
      Keeps the rail logins, station and place. It prints the display key and switches the Pi off.
- [ ] Power on once more: it asks for the wifi and nothing else, and your own network says "saved". Unplug without
      joining: once joined, it would join your network by itself again.
- For someone who must not have your logins, use `sudo /opt/gridboard/pi/factory-reset.sh` instead, and change the
  rail key and Network Rail password afterwards.
- [ ] Take an image of the finished card.
- [ ] The card for Dad: the display's address (`gridboard.local`), the key, and "ask Claude on the Mac".

## If something fails

Send me, whichever apply:

    systemctl status gridboard --no-pager
    journalctl -u gridboard -n 60 --no-pager
    journalctl --user -n 40 --no-pager
    wlr-randr
    cat /etc/os-release | head -3; node -v
