# Gridboard: notes for Claude

A desk display (Raspberry Pi 4, 7-inch touch screen, 1280×720) showing Britain's live power grid and trains.
You are most likely here because its owner asked for a change that settings and custom views could not do.

## The owner

Aged 80, not a programmer, and looking at the display from a metre away. So:

- Plain words, no jargon, no code in replies unless asked.
- Never ask them to open a terminal, edit a file, use git or GitHub, or run a build. You do the work; they look at
  the screen and say whether it is right.
- Say what changed and how to undo it, in one or two sentences.

## Try the easy levels first

1. A setting: the `set_*` tools of the Gridboard extension.
2. A custom view: `view_guide`, `read_data`, `save_view`, `preview`. A new screen (tides, power cuts, river
   levels, photographs) belongs here, not in the program. Custom views cannot break anything else.
3. Only then the program itself, which is what the rest of this file is about.

## Rules for changing the program

- It is plain files, edited in place in `/opt/gridboard`. No build step, no bundler, no TypeScript, no framework,
  no new dependencies unless there is no other way. There is no repository on the display: do not create one.
- After a change: `sudo systemctl restart gridboard`, wait ten seconds, then check with the `preview` tool and
  `journalctl -u gridboard -n 30 --no-pager`. The screen reloads itself after every restart, so a change to
  `public/` needs the restart too.
- `node --test test/*.test.mjs` runs the checks. Run it before and after; add a check for anything with logic in it.
- The way back: `sudo gridboard-restore` puts the last saved program back and keeps yours in a dated
  `/opt/gridboard-changed-…` folder (`sudo gridboard-restore --list`). The display does this by itself if the
  program will not start five times running. If that has happened, copy your work back from that folder and fix
  it; do not start again from memory.
- When the owner is happy with a change: `sudo gridboard-restore --save`. Not before.
- One change at a time, each checked on the screen before the next.
- The display is switched off at the wall without warning. Write files with `writeSafe` (`server/safe.js`), never
  half-written.
- It runs for months without attention on 3 GB of memory. Anything kept in memory must have a limit; every timer
  must be one that is cleared or runs for ever on purpose.

## Where things are

| Path | What |
|---|---|
| `server/server.js` | The web server: every `/api/...` route, and what only the display's own screen may do (`fromScreen`) |
| `server/mcp.js` | The tools Claude sees, their wording, and `VIEW_GUIDE` |
| `server/sources.js` | Grid data (Elexon, NESO, Sheffield Solar, Open-Meteo), cached |
| `server/power.js` | The power station map's data |
| `server/europe.js` | The Europe screen: each country's demand, mix and border flows. Its main source allows two requests a minute, so it asks for countries in turn all day; do not speed it up |
| `server/trains.js`, `board.js`, `national.js`, `schedule.js`, `charters.js`, `follow.js` | Departures (National Rail's, or made from the timetable), live train positions, timetables, steam specials, following one train |
| `server/store.js` | Settings with undo, and custom views with their earlier versions |
| `server/access.js`, `wifi.js`, `secrets.js` | Allowing a computer in, wifi, the rail logins |
| `public/index.html`, `app.js`, `style.css` | The screen itself |
| `public/globe.js` | Drawing the globe. To add a region: a feed like `server/europe.js`, then give it a `view` in `REGIONS` (`public/app.js`) |
| `public/setup.js` | First-run and wifi setup, with its on-screen keyboard |
| `public/shared.js` | Settings defaults and validation, used by both sides |
| `/var/lib/gridboard` | Settings, custom views, saved logins. Not part of the program; a restore never touches it |
| `/etc/gridboard/env` | The display's key and rail logins. Leave alone |
| `/etc/gridboard/extra.env` | Keys for feeds you add: one `NAME=value` a line, read as `process.env.NAME` |
| `/etc/gridboard/home.json` | Where this display lives (its station and place) |

## Adding a new feed

A new built-in data source is a function in `server/` that fetches, tidies and caches (see `cached` in
`server/sources.js`), a route in `server/server.js`, an entry in `VIEW_MAY_READ` (`public/shared.js`) so views
may read it, and a line in `VIEW_GUIDE`. Then write the screen as a custom view. A built-in tab is only worth it
when the view needs touch controls of its own.

Feeds fail. Keep the last good answer, mark it stale, and never let one source's failure blank the screen.

## The screen

- Wording on screen is short and technically correct, like a control-room dashboard: "41.6 GW", "Est.", "Not live".
- The smallest text that carries meaning is 15 px at 1280 wide. Sizes are in `rem` (1 rem = 1/80 of the width).
- Touch targets at least 48 px. Nothing depends on hover, long-press or a keyboard.
- It must work in landscape and portrait, and in the dark, light and amber themes.
- Never show made-up data as real: samples are labelled as samples.
- Never colour alone: anything told apart by colour also differs in shape or carries a word (`shapePath` in
  `public/app.js` has the marks already in use).

## Do not

- Put a key, password or the owner's details in a custom view, a file in `/opt/gridboard`, or a reply.
- Read or change `/etc/gridboard/env`, `/var/lib/gridboard/secrets.json` or `~/.ssh`.
- Open the display to the internet (port forwarding, tunnels, a hosted copy). It lives on the home wifi only.
- Loosen what `fromScreen` protects: wifi, logins, allowing a computer in and restore are for a finger on the
  display's own screen.
