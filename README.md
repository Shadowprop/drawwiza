# 🪄 Wiza Draw

An internal draw-and-guess game for the Wiza team. One person draws a word; everyone else races to guess it in chat.

## Run it

Needs only Python 3 (already on every Mac), no installs.

```bash
python3 server.py
```

Open http://localhost:3000, create a room, and click **Copy invite link**. Teammates on the same network (office Wi-Fi or VPN) can join with that link. The server prints the LAN address when it starts. Use `PORT=4000 python3 server.py` to change the port.

## Put it online (Render)

1. Push this folder to a GitHub repository.
2. In Render, choose **New > Blueprint**, pick the repository, and click **Apply**. `render.yaml` sets everything up on the free plan.
3. Share the `https://….onrender.com` link. Anyone with it can play, with no sign-in.

The free plan sleeps after 15 minutes without visitors; the first visit after that takes about 30 seconds to wake it. Games live in memory, so a restart or redeploy ends any games in progress.

## How it plays

- The host picks rounds and draw time, then starts. You need at least 2 players.
- Each round, everyone takes one turn drawing. The drawer picks one of 3 words.
- Guessers type in chat. Faster correct guesses earn more points (50–500), and the drawer earns a bonus for each correct guess.
- Letters are revealed as hints while time runs out. Near-misses get a private "close!" nudge.
- After you guess, your chat is only visible to the drawer and others who guessed, so nobody leaks the answer.
- Refreshing the page puts you back in your room.

## Files

| File | What it is |
|---|---|
| `server.py` | Game server: rooms, turns, timers, scoring. Python standard library only. |
| `words.txt` | The word list. Add or remove words here, one per line. |
| `public/index.html`, `public/app.js` | Browser client: canvas, chat, lobby, overlays. |
| `public/style.css` | Theme. Brand colors are the variables at the top. |

## Ideas for later

Fill/bucket tool, sounds, custom word lists per room, Slack sign-in and avatars, a persistent leaderboard, and hosting it somewhere permanent so it works off the office network.
