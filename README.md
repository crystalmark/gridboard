# Gridboard

A desk display for a Raspberry Pi 4 with the 7-inch Touch Display 2: Britain's live power grid, a station departure
board, and whatever else its owner asks Claude to add. Everything runs on the Pi. Nothing is hosted elsewhere.

```
Pi ── server/server.js (port 3002)
      ├─ /              the screen (public/), shown by Chromium in kiosk mode
      ├─ /api/grid …    live data, fetched and cached by the Pi
      ├─ /custom/<n>/   views added later, one HTML page each, sandboxed
      ├─ /api/wifi      wifi setup, for the Pi's own screen only
      └─ /mcp/<key>     the tools Claude uses, for the home network

Owner's computer ── Claude Desktop ── extension/ (a few lines) ── http://gridboard.local:3002/mcp/<key>
```

## What the owner can ask Claude for

- **Settings**: which view shows, a timetable ("trains in the morning, the grid in the evening"), the station and
  destination, which grid panels show, theme, text size, a message along the bottom, and which way up the screen
  is (landscape or portrait, either way round; also the "Turn the screen" button on the setup page). Every change can be undone.
- **Follow a train**: "follow the train between Skipton and Leeds" switches to a close-up map that travels with
  the next train on that journey: next stop, countdown, lateness, the stops to come. Its position and speed are
  worked out from the timetable and reported delay, so the screen says "about".
  "Zoom out to 20 miles" (or the + and − buttons on the screen) changes how much of the country the map shows;
  every station in view is named.
- **Europe**: "show Europe" puts up a map of who is exporting and importing electricity, with an arrow over every
  border. Tap a country for its own screen: demand, mix and borders ("show me Spain" does the same). "Which country is exporting the most?" is answered from the
  same data.
- **Power map**: "show the power map" puts up a map of every large power station and wind farm sized by its output,
  the cables abroad, each region shaded by carbon intensity, and wind and cloud. Tap a station, cable or region for
  detail; drag, or use + and − to zoom. "What are the biggest power stations running?" is answered from the same data.
- **New views**: Claude writes one self-contained HTML page (`view_guide` tells it how), saves it, and looks at the
  result with `preview`, a photograph of the screen. A custom view cannot affect the built-in ones, keeps its previous
  version, and can be deleted.

Changes to the built-in views themselves are made in this repository and sent with `pi/push.sh`.

## Run it on a laptop

    npm install
    npm run dev          # http://localhost:3002   (add ?wifidemo to see the wifi setup screen)
    npm test

Without `RAIL_API_KEY` the trains are samples and the screen says so.

## Put it on the Pi

1. Raspberry Pi OS (64-bit, with desktop), set to log in to the desktop automatically, on your own wifi for now.
2. Copy this repository to the Pi and run `sudo pi/install.sh` (or, from here, `pi/push.sh pi@<address>`).
   It installs the service, the kiosk, the wifi permission and the name `gridboard.local`, and prints the display key.
3. Reboot. The display opens on its setup screen: wifi, then the two free rail logins (each can be skipped, and
   shows sample trains until filled in), then "All set" with the address and key for Claude.
   - Departure board and follow-a-train: a key from raildata.org.uk ("Live Departure Board"). Without it, but with
     the Network Rail account below, the board is made from the timetable and each train's live lateness
     (`server/board.js`) and says so beside the station name: real trains, booked platforms, no platform changes,
     delay reasons or coach counts. With neither, sample trains.
   - Map of every train and the national figures: a Network Rail open data account
     (publicdatafeeds.networkrail.co.uk, "Train Movements").
   Both are typed in on the screen, checked, and kept in `/var/lib/gridboard/secrets.json` (readable only by the
   service). Neither live path has been run against the real service yet.

Holding a finger on the clock for three seconds opens setup again later (a different wifi, a new key).

## Before it is wrapped

    sudo /opt/gridboard/pi/reset-for-gift.sh               # for someone you trust with your rail logins
    sudo /opt/gridboard/pi/reset-for-gift.sh --keep-keys   # the same, and keep your own computer allowed in

Next time it is plugged in it asks for the wifi and nothing else, then starts. It keeps the rail logins and other
feeds' keys, its station and place (they become its home), and the wifi networks it knows. It does not join a known
network by itself any more: on the setup screen that network says "saved" and is joined with a tap, no password. The
other settings and the custom views are cleared. It prints the display key for the card and switches the Pi off.

It also closes the doors used while building it: every computer allowed to log in is forgotten (unless
`--keep-keys`), password login over the network is switched off, and what was left from trying it out (programs set
aside by a restore, the installer's copy, fetched timetables, shell history) is removed. Afterwards the only way in
over the network is "Allow this computer", so try that once before running the reset.

### Factory reset

    sudo /opt/gridboard/pi/factory-reset.sh                # for someone who must not have your logins

Everything goes: rail logins, every feed's key, all wifi networks, settings, home, custom views, changes to the
program, computers allowed in, the login password, and the copy of the wifi password Raspberry Pi Imager left on the
card. It makes a new display key and opens on the full setup. A memory card cannot be wiped for certain by the Pi
itself, so also make a new rail key and change the Network Rail password.

## Left running for months

- Everything kept in memory has a limit: fetched data is dropped when nothing has asked for it in half an hour,
  train records a day after their day ends, and a feed connection takes its timers with it when it closes.
- The card is written only when a setting changes, once a day for timetables, and at most every ten minutes for
  late-planned specials. Logs and the browser's profile are kept in memory.
- The page starts afresh once a night (about 04:00) when nobody is using it and the program is there to serve it.
- `pi/kiosk.sh` watches the page: if the program is up but the page has not reported in for three minutes (a frozen
  or crashed page), the browser is closed and started again.
- The program itself is restarted by systemd if it stops, is held to 800 MB, and goes back to its saved version if
  it will not start.

## Switched off at the wall

The display is expected to lose power without warning, and is built for it:
- Every file it keeps (settings, custom views, rail logins, timetables) is written whole or not at all
  (`server/safe.js`), and settings and logins also have a spare copy from the last good start.
- `pi/install.sh` keeps system logs in memory (so they are lost at power-off), turns off the swap file, and
  `pi/kiosk.sh` keeps the browser's profile in memory. Day to day, about the only thing written to the card is the
  timetable file, once a night.
- Not done: a read-only system partition (Raspberry Pi OS "overlay file system"). It protects the operating system
  itself completely, but wifi details, settings and updates then need a separate writable partition. Worth doing only
  if a card is ever corrupted in use. Use a "high endurance" card, and keep an image of the finished card.

## Touch

Every screen answers a tap with a sheet of detail in the same style (it closes after a minute, or with ✕):
- Grid: a fuel (now, share, its last 24 hours), a cable country (each cable), any moment on the 24-hour chart
  (the mix then), and what frequency and carbon intensity mean.
- Trains: the trains move along the lines between reports, each on its own timetable. A tap on one shows its
  headcode, journey, operator, last report, lateness and next stop, with "Follow" to ride along on the follow
  screen (a train whose timetable is not known stays at its last report and cannot be followed); + and − zoom the
  map; any station (its
  departures, steam due, "show this station on the board", "watch for steam here"), a row of the board (calling
  points, "follow this train"), and a button for region or all of Britain.
- Follow: any station on the map or in the list; the train's tag offers "stop following".
- Steam: a tap on a train, on the map or in the list, follows it at once (one with no known route shows its details).
- Beside the clock: ◐ steps through the themes, ⚙ opens settings (so does a tap on the clock). Settings has what the
  display shows (a screen picked from the menu stays; "Take turns" switches by itself), theme, text size, turning the screen, wifi and accounts,
  and the place. "Large" text enlarges the labels and notes; the big figures and the board stay as they are.
- Night dimming: from 22:30 to 06:30 the screen drops to a quarter brightness. A touch brings it to full for two
  minutes. Settings has Off, Dim and Screen off; other hours or another level through Claude ("dim the screen from
  ten at night", "screen off overnight"). On the Pi it turns the panel's own backlight down, so off is really dark;
  on a laptop the page darkens itself. When the screen is off, the first touch only wakes it.
- The Follow screen has its own "Stop following" button. Following always asks first: a tap on a departure or a
  steam train opens its details, with a Follow button.
- Setup appears by itself only when wifi has been gone for about half a minute, and goes away when it comes back.
- Settings: a tap on the clock opens theme (dark, light, amber), text size, "Turn" for which way up the screen is,
  the way into wifi and account setup, the place (town or postcode district, for the weather line and the local carbon figure), and the address and key the Claude extension asks for. Holding the clock for three seconds still opens setup directly.
- Grid: headline figures along the top, one bar of where the electricity is coming from, a frequency dial, and a
  panel that takes turns between the last 24 hours, the largest generators and the interconnectors. A tap on that
  panel's heading moves it on; a tap on a block of the bar, the dial, the carbon figure, a generator, a cable or a
  moment in the chart opens its detail.
- Menu: **Power** and **Trains** (Departures, Steam, and Following while a train is being followed), then any views
  Claude has added. Power is a journey, with a trail along the top to go back by: **Globe** › a region › a country.
  Turn the globe with a finger and tap Europe to close in on it, then tap a country. Britain opens at Generators, with Grid beside it;
  every other country opens at its Map, with its own Grid beside it: demand, carbon, mix, mains frequency and 24 hours. Tapping Power a second time goes
  out to the globe.
- Power map: the fuel buttons along the top filter the map (tap again to clear); a tap on a station or wind farm
  zooms to it and shows its detail beside the map.
- Maps: drag any map to look around. A "Back to the train" / "Re-centre" button appears, and the map eases back by
  itself after 30 seconds. The "Map" button (or Claude: "show the satellite map") chooses what maps are drawn over:
  plain (the display's own), street (OpenStreetMap), terrain (OpenTopoMap) or satellite (Esri World Imagery). Those
  three fetch map pictures from the internet and are credited on the map; check each provider's terms of use before
  relying on one.
Buttons that change settings work only on the display's own screen; on a TV or laptop showing the page they say so.
Station codes for all of Britain come from github.com/davwheat/uk-railway-stations, matched to NaPTAN positions.

## Steam finder

The Steam screen (under Trains) maps every charter train with its route, lists them with when each passes the chosen place (the
display's home, 10 miles, to start with), and a gold banner appears on every view when one is near or due within the
hour. Tapping the banner follows that train with its whole route in gold; a row or a train on the map opens its
details, with a Follow button. Through Claude: "any steam trains today?",
"alert me within 15 miles of Settle", "1Z52 is Flying Scotsman", "follow the Fellsman".

What it can and cannot know: rail data marks a train as a special (a "Z" headcode: 1Z a charter, 5Z its empty
coaches, 0Z an engine on its own), never as steam. Each one shows as Steam (tagged by the owner), Likely steam (a
charter by an operator that mostly runs steam) or Special.

Until the Network Rail login is in, the charters are SAMPLES on real routes. With it (and the SCHEDULE feed ticked on
the account) `server/schedule.js` fetches the day's schedule file once a day, a little after 03:00, keeps the
specials in full and every other train of the day packed small (about ten seconds on a laptop, some tens of megabytes
of download, about 7 MB kept in `schedules.json`), and joins each to its live train. That gives the
route ahead, passing times, alerts before a train arrives, and follow. Positions between reports are worked out from
the timetable and the last reported delay. Specials planned too late for the daily file come from the VSTP feed (tick "VSTP" on the Network Rail account as
well): the display asks for it on the same connection, and gives up for half a day if the feed objects, so the train
movements are never lost over it. `/api/steam` reports `latePlans` (subscribed, messages seen). Until a late plan
has been received, such a train shows where it last reported and the way it has come, and cannot be followed.

## Power map

Station and wind farm figures are what each unit has told the system operator it plans to produce, adjusted by any
instruction the control room has since given it. Metered output per unit is only published days later, so this is the
nearest thing to live; wind farms in particular can differ from their plan. Small sites that are not in the balancing
market (most solar, small wind) are not on the map. A ringed wind farm has been told to turn down.

`server/data/plants.json` and `server/data/regions.json` are built by `node scripts/build-power.mjs`. About a sixth of
output comes from units the station list does not place; newer large sites are added by hand in that script.

## Europe screen

`server/europe.js`; no key is needed for any of it.

| Source | Covers | How old |
|---|---|---|
| Elexon | Britain: demand, mix, every interconnector | Minutes |
| RTE (éCO2mix) | France: demand, mix, net exchange | About 15 minutes |
| Energinet | Denmark's borders | 1–2 minutes |
| Statnett | Nordics and Baltics: demand, generation, net exchange | 45–75 minutes when checked |
| Energy-Charts (Fraunhofer ISE) | Every other country and border, and the mix for the Nordics and Baltics | 2–6 hours |

- Energy-Charts allows two requests a minute of each kind, so after a restart it takes about a quarter of an hour to
  hear of every country; the screen shows how far it has got. After that each is asked again hourly, or every two and
  a half hours while nobody has the screen up. Nothing is written to the card.
- Live means under 45 minutes old. Solid arrows are live, dashed ones older, and figures over nine hours old are dropped. Live and older figures
  sit side by side, so a country's borders need not add up exactly to its net figure.
- The globe (`public/globe.js`) shows only Europe as live, because only Europe has a feed; the other regions say so.
  The shading is the real night, and it draws fewer pictures a second on a slow machine. Not yet seen on a Pi. Its
  outlines are `server/data/world.json`, from `scripts/build-world.mjs` and the same source.
- Energy-Charts gives 0 for a border that has not reported yet. Zeros at the end of the day so far are ignored, and the
  reading before them used, until they have lasted two and a half hours.
- Statnett's feed sometimes sends a figure with most of a country missing; a reading that means more trade than the
  country's cables can carry, or whose fuels do not add up, is dropped.
- Outlines: `server/data/europe.json`, built once by `scripts/build-europe.mjs` from Natural Earth (public domain).
- Not included: power station and transmission outages. ENTSO-E publishes them, with a free token.
- Statnett's and Energinet's reuse terms have not been confirmed.

## Claude Desktop on the owner's computer

The display hands over its own extension, so nothing has to be copied to the computer:

1. On the computer, on the same wifi, open `http://gridboard.local:3002/extension` in a browser. `gridboard.mcpb`
   downloads.
2. Open the file. Claude Desktop offers to install it (or: Settings → Extensions).
3. Enter the display key.

Both the address and the key are on the display: ⚙, "Claude extension". The file is packed by the
display from `extension/` each time it is asked for, and holds no key or other secret.

### Changing the display's own program: "Allow this computer"

Settings and custom views need nothing more than the extension. Changing the program itself (a new background feed,
a fix to a built-in view) needs a login to the Pi, and that is given by a tap, not a password:

1. On the computer, in Claude Desktop's Code tab, ask Claude to "set up access to the display".
2. Claude sends that computer's public SSH key through the extension (`allow_computer`). A public key is not a secret.
3. The display asks "Allow Dad's Mac to log in?". Tap Allow (it stops asking after five minutes).
4. Claude can now `ssh <user>@gridboard.local`. The program is in `/opt/gridboard`.

Allowed computers are listed on the display (⚙), each with Remove. Only a finger on the display can
allow or remove one. `pi/install.sh` switches password login off once a key is in place; until then it says so.
A computer allowed in has full control of the Pi.

**No repository, no build.** The program is plain files in `/opt/gridboard`; Claude on the owner's computer edits
them in place and restarts the display. The way back is on the Pi itself (`pi/restore.sh`):

- The display keeps its last saved program beside the running one (`/opt/gridboard-original`).
- `sudo gridboard-restore` puts it back; the changed files are kept in a dated `/opt/gridboard-changed-…` folder
  (the newest three; `--list` shows them), so work in progress is never lost to a restore.
- If the program will not start (five tries in two minutes), the display puts it back by itself.
- On the display: ⚙, "Restore".
- `sudo gridboard-restore --save` makes the running program the saved one, once a change is known to be good. The
  one it replaces is kept as `/opt/gridboard-original-before`.
- Running `pi/install.sh` again over a display whose program has been changed keeps that version aside first.
- `CLAUDE.md` (in `/opt/gridboard`) is the briefing for Claude: who the owner is, the rules for changing the
  program, where everything lives. `computer_access` tells Claude to read it first.
- A key for a feed added later goes in `/etc/gridboard/extra.env` (`NAME=value`), which the login user may write.

**Custom views are safer still.** Every save keeps the one before (the last ten per view), `restore_view` goes
back to any of them, and a deleted view can be brought back. `preview` lists what the view itself reports (script
errors with line numbers, addresses it could not fetch, images that did not load), and `read_data` shows Claude
what a data route returns right now, so a view is written against the real thing.

**When the display is off.** The extension still starts and answers: it remembers the display's tools from last
time and adds `display_status`, which says in plain words whether the display can be reached and what to check.

Settings, custom views and keys are never touched by a restore. Still keep an image of the finished card.

## Railway lines on the maps

    node scripts/build-tracks.mjs     # OpenStreetMap main and branch lines → server/data/tracks.json

Optional: without the file the maps show stations and trains only, and a followed train's route is drawn through
its stops. The public OpenStreetMap query servers are often busy; the script retries and can be re-run.

## Data

Elexon BMRS (generation by fuel, interconnectors, frequency, each unit's planned output and instructions),
NESO embedded wind estimate (wind farms on local networks, added to the wind figure and to demand),
Power Station Dictionary (station positions, MIT), NESO licence area outlines (NESO Open Data Licence), NESO Carbon Intensity, Sheffield Solar PV_Live,
Open-Meteo, National Rail Darwin via the Rail Data Marketplace, Network Rail open data (TRUST train movements),
NaPTAN station positions (OGL), OpenStreetMap railway lines (ODbL). Attribution is shown on screen.

## A first project for the owner: power cuts

The stream this display is modelled on shows homes without power: a national count, a list by region and dots on
the map. It is not built here, and it is a good first thing to ask Claude for, as a custom view ("add a power cuts
view: homes without power near Skipton and across the north, as a list and a map").

Each of the six network operators publishes its own feed. Checked on 20 December 2026:

| Operator | Covers | Feed | Usable from a custom view |
|---|---|---|---|
| Northern Powergrid | Yorkshire (Skipton), North East | `northernpowergrid.opendatasoft.com`, dataset `live-power-cuts-data` | Yes: no key, about 600 records, each with place, postcode, position, homes affected, reason, estimated restoration |
| UK Power Networks | London, East, South East | `ukpowernetworks.opendatasoft.com`, dataset `ukpn-live-faults` | Yes: no key |
| Electricity North West | North West | `electricitynorthwest.opendatasoft.com`, dataset `live_incidents` | No: needs a free account and key |
| SP Energy Networks | South Scotland, North Wales, Merseyside | `spenergynetworks.opendatasoft.com`, dataset `distribution-network-live-outages` | No: needs a free account and key |
| National Grid Electricity Distribution | Midlands, South West, South Wales | `connecteddata.nationalgrid.co.uk`, dataset `live-power-cuts` | Not checked: probably needs a free token |
| SSEN | North Scotland, Southern England | `data.ssen.co.uk` | Not checked |

The first four share one way of asking: `https://<portal>/api/explore/v2.1/catalog/datasets/<dataset>/records?limit=100`.

- **Start with Northern Powergrid and UK Power Networks.** A custom view can read both directly, which already gives
  the local picture and a fair part of England. `/api/power/regions` gives the region outlines for a map.
- **The other four need a key**, and a custom view must not hold one. They belong in the display's own code
  (a `server/powercuts.js` beside `server/power.js`, keys entered on the setup page as the rail ones are), sent with
  `pi/push.sh`. Until then the view should say which regions it covers so a blank area is not read as "no cuts".
- A national "homes without power" total needs all six; with two it is a partial figure and should be labelled so.

## More ideas for the owner

Both of these can be asked of Claude as custom views. Checked on 21 December 2026: Wikipedia's summary service
(`https://en.wikipedia.org/api/rest_v1/page/summary/<Article_title>`) needs no key, can be read from a custom view,
and gives a short description and a photograph (`thumbnail.source`) for a power station, a locomotive class or a
class of train. Photographs there are free to show with a credit to Wikipedia / Wikimedia Commons.

**Photos and details of generating sites** ("show a photo and some facts about each power station, biggest first").
- `/api/power` lists every site with its name, fuel, capacity and output now.
- Most large stations have a Wikipedia article (Heysham, Drax, Dinorwig, Hornsea). The article title is not always
  the site's name here ("Heysham 1" is "Heysham nuclear power station"), so Claude should search for the title and
  leave the photo out where nothing fits, never show a wrong one. Small wind farms and new batteries often have none.

**Photos and details of individual trains** ("when I follow a train, show what kind of train it is").
- What the display knows about a train is its headcode, operator, journey and lateness (`/api/follow`). It does
  NOT know which actual unit or locomotive is running: no free feed says. So an honest view shows the kind of train
  that operator normally runs on that route (Northern's Skipton to Leeds trains are Class 331 or 333), labelled
  "typical", not a claim about the train in front of you.
- Steam specials are the exception worth doing first: once a charter is tagged with its locomotive (Claude's
  `tag_steam_train`), its name is known, and named engines have articles and photographs.

## Licence and data

The program is under the MIT licence (`LICENSE`). The data it ships with and the services it calls are not:

| What | From | Terms |
|---|---|---|
| `server/data/stations-geo.json` | NaPTAN, Department for Transport | Open Government Licence v3 |
| `server/data/tracks.json` | OpenStreetMap, via Overpass | © OpenStreetMap contributors, ODbL: credit them, and share changes to the data alike |
| `server/data/plants.json` | Power Station Dictionary (OSUKED), Elexon BMRS | MIT; Elexon's BMRS licence |
| `server/data/regions.json` | NESO licence-area outlines | NESO Open Data Licence |
| `server/data/europe.json`, `world.json` | Natural Earth 1:50m countries | Public domain |

The display credits these on screen; a copy must keep the credits. Nothing in this repository is a key or an account.
To run a copy you need your own free accounts (Network Rail open data, Rail Data Marketplace) and must meet each
service's terms yourself, including Elexon, NESO, Sheffield Solar, Energy-Charts (CC BY 4.0), RTE
(Licence Ouverte), Energinet, Statnett, Open-Meteo (non-commercial use only without a
paid plan), postcodes.io, Wikipedia, and whichever map tiles you switch on (OpenStreetMap's and Esri's tile servers
allow light personal use, not a public site).

The program's default place is York. A display's own home (station, place, postcode, steam watch) is a small file
on the device, `/etc/gridboard/home.json`, written by `pi/reset-for-gift.sh`; "reset to defaults"
returns there.

## Not built yet

Power cuts (see above), the generative music, a physical button, an ESP32 side gadget.
