#!/usr/bin/env python3
"""Wiza Draw: a small multiplayer draw-and-guess game server.

Pure Python standard library, no installs needed. Run with:
    python3 server.py
then open http://localhost:3000

Transport: the browser receives game events over Server-Sent Events (/events)
and sends actions with small JSON POSTs (/api/...).
"""
import json
import os
import queue
import random
import re
import secrets
import socket
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(HERE, "public")
PORT = int(os.environ.get("PORT", "3000"))

CHOOSE_TIME = 15      # seconds the drawer gets to pick a word
TURN_END_TIME = 6     # seconds the "the word was..." screen stays up
GRACE = 20            # seconds a disconnected player is kept (covers page refreshes)
MAX_PLAYERS = 30
AVATAR_COLORS = ["#6C47FF", "#FF8A3D", "#1FB57A", "#2D7FF9", "#E83E8C",
                 "#FFC94A", "#18B4C9", "#FF4D4D", "#8E6CFF", "#7ED957"]
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


# Difficulty levels and their point multipliers. words.txt groups words under [easy] etc.
LEVELS = {"easy": 1.0, "medium": 1.5, "hard": 2.0}

# Streak bonus: guessing correctly on consecutive turns multiplies your points.
# Key = turns in a row including this one; 5 or more uses the top value.
STREAK_BONUS = {1: 1.0, 2: 1.2, 3: 1.5, 4: 1.75, 5: 2.0}


def streak_bonus(streak):
    return STREAK_BONUS[max(1, min(streak, 5))]


# Gallery vote categories: "best" = Best drawing, "wtf" = What even is that?
VOTE_CATEGORIES = ("best", "wtf")

# Teams mode: up to four wizard-themed teams. A team's score is its members' points added up.
TEAMS = [
    {"name": "Wizards", "emoji": "🧙", "color": "#6C47FF"},
    {"name": "Dragons", "emoji": "🐉", "color": "#E5484D"},
    {"name": "Owls", "emoji": "🦉", "color": "#2D7FF9"},
    {"name": "Unicorns", "emoji": "🦄", "color": "#E83E8C"},
]

# Sabotage shop: spend points while someone is drawing. One purchase per player per turn.
SHOP = {
    "hint": {"cost": 100},                 # one extra letter, just for you
    "fog": {"cost": 150, "secs": 6},       # blur a rival's canvas
    "freeze": {"cost": 200, "secs": 8},    # a rival can't guess for a while
}

# Blind mode: the drawer can't see their own canvas. Drawer points x3, or -100 if nobody gets it.
BLIND_MULT = 3
BLIND_PENALTY = 100


def load_words():
    tiers = {level: [] for level in LEVELS}
    level = "medium"  # words above any heading count as medium
    with open(os.path.join(HERE, "words.txt"), encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            heading = re.fullmatch(r"\[(\w+)\]", s)
            if heading:
                level = heading.group(1).lower() if heading.group(1).lower() in LEVELS else "medium"
                continue
            tiers[level].append(s.lower())
    return {level: list(dict.fromkeys(words)) for level, words in tiers.items()}


WORDS = load_words()
LOCK = threading.RLock()   # one lock guards all game state; plenty for an office game
ROOMS = {}


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))  # no packets are sent; this just picks the LAN interface
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "localhost"


LAN_URL = f"http://{lan_ip()}:{PORT}"


def clean_text(value, limit):
    text = re.sub(r"[\x00-\x1f\x7f]", "", str(value or ""))
    return re.sub(r"\s+", " ", text).strip()[:limit]


def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def edit_distance(a, b):
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


class Player:
    def __init__(self, name, color):
        self.id = secrets.token_hex(8)
        self.name = name
        self.color = color
        self.score = 0
        self.turn_points = 0
        self.streak = 0          # correct guesses in a row (turns you draw don't count)
        self.team = None         # index into TEAMS when teams mode is on
        self.bought_turn = 0     # turn_id of this player's last shop purchase
        self.frozen_until = 0.0  # can't guess until this time (shop: freeze)
        self.extra_revealed = set()  # letters revealed just for this player (shop: hint)
        self.guessed = False
        self.q = None
        self.connected = False
        self.announced = False
        self.left_at = time.time()

    def send(self, msg):
        if self.q is not None:
            self.q.put(msg)


class Room:
    def __init__(self, code):
        self.code = code
        self.players = {}
        self.host = None
        self.phase = "lobby"   # lobby -> choosing -> drawing -> turn_end -> ... -> game_over
        self.rounds = 3
        self.draw_time = 80
        self.round = 0
        self.queue = []
        self.drawer = None
        self.word = None
        self.level = None      # difficulty of the word being drawn
        self.choices = []      # [{"word", "level"}] offered to the drawer
        self.deadline = None
        self.strokes = []
        self.revealed = set()
        self.hints_given = 0
        self.used_words = set()
        self.reason = ""
        # End-of-game gallery: one entry per finished drawing, plus everyone's votes.
        self.turn_id = 0           # increases every turn; identifies drawings
        self.drawer_name = ""
        self.gallery = []          # [{"id", "drawer", "drawerName", "word", "level", "ops"}]
        self.teams_count = 0       # 0 = everyone for themselves, else 2-4 teams
        self.blind = False         # the current drawer chose blind mode
        self.votes = {cat: {} for cat in VOTE_CATEGORIES}   # category -> {voter id: drawing id}

    # ---------- messaging ----------
    def broadcast(self, msg, only=None):
        for p in self.players.values():
            if only is None or only(p):
                p.send(msg)

    def system(self, text, kind="system"):
        self.broadcast({"type": "chat", "kind": kind, "text": text})

    def masked(self, p=None):
        shown = self.revealed | (p.extra_revealed if p else set())
        return "".join(c if (not c.isalnum() or i in shown) else "_"
                       for i, c in enumerate(self.word))

    def team_scores(self):
        if not self.teams_count:
            return []
        return [{"index": i, **TEAMS[i],
                 "score": sum(q.score for q in self.players.values() if q.team == i),
                 "size": sum(1 for q in self.players.values() if q.team == i)}
                for i in range(self.teams_count)]

    def assign_teams(self):
        """Shuffle everyone into balanced teams (or clear teams when teams mode is off)."""
        people = list(self.players.values())
        random.shuffle(people)
        for i, q in enumerate(people):
            q.team = i % self.teams_count if self.teams_count else None

    def smallest_team(self):
        sizes = [sum(1 for q in self.players.values() if q.team == i) for i in range(self.teams_count)]
        return sizes.index(min(sizes))

    def snapshot(self, p):
        show_word = bool(self.word) and (
            p.id == self.drawer or p.guessed or self.phase == "turn_end")
        now = time.time()
        ends_in = max(0, int((self.deadline - now) * 1000)) if self.deadline else None
        return {
            "teamsCount": self.teams_count,
            "teams": self.team_scores(),
            "blind": self.blind if self.word else False,
            "shop": {k: v["cost"] for k, v in SHOP.items()},
            "boughtThisTurn": self.phase == "drawing" and p.bought_turn == self.turn_id,
            "frozenMs": max(0, int((p.frozen_until - now) * 1000)) if self.phase == "drawing" else 0,
            "type": "state",
            "room": self.code,
            "lanUrl": LAN_URL,
            "host": self.host,
            "phase": self.phase,
            "round": self.round,
            "rounds": self.rounds,
            "drawTime": self.draw_time,
            "drawer": self.drawer,
            "endsIn": ends_in,
            "hint": self.masked(p) if self.word else None,
            "word": self.word if show_word else None,
            "choices": [{**c, "mult": LEVELS[c["level"]]} for c in self.choices]
            if (self.phase == "choosing" and p.id == self.drawer) else None,
            "level": self.level if self.word else None,
            "mult": LEVELS[self.level] if self.word and self.level else None,
            "reason": self.reason,
            "turnId": self.turn_id,
            **(self.gallery_view(p) if self.phase == "game_over" else {}),
            "players": [
                {"id": q.id, "name": q.name, "color": q.color, "score": q.score,
                 "turnPoints": q.turn_points, "guessed": q.guessed, "connected": q.connected,
                 "streak": q.streak, "team": q.team}
                for q in self.players.values()
            ],
        }

    def gallery_view(self, p):
        """Gallery summary for one player: drawings (without strokes), vote counts, their votes."""
        counts = {cat: {} for cat in VOTE_CATEGORIES}
        for cat, ballots in self.votes.items():
            for drawing_id in ballots.values():
                counts[cat][drawing_id] = counts[cat].get(drawing_id, 0) + 1
        return {
            "gallery": [
                {"id": d["id"], "drawer": d["drawer"], "drawerName": d["drawerName"],
                 "word": d["word"], "level": d["level"],
                 **{cat: counts[cat].get(d["id"], 0) for cat in VOTE_CATEGORIES}}
                for d in self.gallery
            ],
            "myVotes": {cat: self.votes[cat].get(p.id) for cat in VOTE_CATEGORIES},
        }

    def push_state(self):
        for p in self.players.values():
            p.send(self.snapshot(p))

    # ---------- game flow ----------
    def start_game(self, rounds, draw_time):
        self.rounds, self.draw_time = rounds, draw_time
        for p in self.players.values():
            p.score = 0
            p.turn_points = 0
            p.streak = 0
        self.round = 0
        self.used_words = set()
        self.gallery = []
        self.votes = {cat: {} for cat in VOTE_CATEGORIES}
        self.system("Game started. Good luck, wizards! 🪄", kind="good")
        self.next_round()

    def next_round(self):
        self.round += 1
        if self.round > self.rounds:
            return self.end_game()
        self.queue = list(self.players.keys())
        self.system(f"Round {self.round} of {self.rounds}")
        self.next_turn()

    def next_turn(self):
        while self.queue:
            pid = self.queue.pop(0)
            if pid in self.players:
                return self.begin_choosing(pid)
        self.next_round()

    def begin_choosing(self, pid):
        self.phase = "choosing"
        self.drawer = pid
        self.word = None
        self.level = None
        self.reason = ""
        # One word from each difficulty level, so the drawer can play it safe or go for 2x.
        self.choices = []
        for level, words in WORDS.items():
            pool = [w for w in words if w not in self.used_words] or words
            if pool:
                self.choices.append({"word": random.choice(pool), "level": level})
        self.deadline = time.time() + CHOOSE_TIME
        self.strokes = []
        self.revealed = set()
        self.hints_given = 0
        self.blind = False
        for p in self.players.values():
            p.guessed = False
            p.turn_points = 0
            p.extra_revealed = set()
            p.frozen_until = 0.0
        self.broadcast({"type": "clear"})
        self.push_state()

    def choose(self, choice, blind=False):
        self.word = choice["word"]
        self.level = choice["level"]
        self.used_words.add(self.word)
        self.phase = "drawing"
        self.deadline = time.time() + self.draw_time
        self.turn_id += 1
        drawer = self.players.get(self.drawer)
        self.drawer_name = drawer.name if drawer else "Someone"
        mult = LEVELS[self.level]
        article = "an" if self.level[0] in "aeiou" else "a"
        self.blind = bool(blind)
        self.system(f"{drawer.name if drawer else 'Someone'} is drawing {article} {self.level} word "
                    f"({mult:g}x points)!")
        if self.blind:
            self.system(f"🙈 {self.drawer_name} is drawing BLIND: {BLIND_MULT}x drawer points, "
                        f"or -{BLIND_PENALTY} if nobody gets it!", kind="good")
        self.push_state()

    def end_turn(self, reason, played=False):
        """played=True when the turn ran its course (time ran out or everyone guessed).
        Only then does missing the word break a streak; a drawer leaving doesn't."""
        self.phase_before_end = self.phase
        self.phase = "turn_end"
        self.reason = reason
        self.deadline = time.time() + TURN_END_TIME
        if self.word:
            self.system(f'{reason} The word was "{self.word}".')
        if self.word and self.strokes and self.phase_before_end == "drawing":
            self.gallery.append({"id": self.turn_id, "drawer": self.drawer, "drawerName": self.drawer_name,
                                 "word": self.word, "level": self.level, "ops": list(self.strokes)})
        if played and self.word:
            for p in self.guessers():
                if not p.guessed and p.streak:
                    if p.streak >= 3:
                        self.system(f"{p.name}'s 🔥{p.streak} streak is over.", kind="leave")
                    p.streak = 0
            drawer = self.players.get(self.drawer)
            if self.blind and drawer and not any(q.guessed for q in self.guessers()):
                lost = min(BLIND_PENALTY, drawer.score)
                drawer.score -= lost
                drawer.turn_points -= lost
                self.system(f"🙈 Nobody got {drawer.name}'s blind drawing: -{lost} points.", kind="leave")
        self.push_state()

    def end_game(self):
        self.phase = "game_over"
        self.deadline = None
        self.drawer = None
        self.word = None
        ranked = sorted(self.players.values(), key=lambda p: -p.score)
        if ranked:
            self.system(f"Game over! 🏆 {ranked[0].name} wins with {ranked[0].score} points.", kind="good")
        teams = sorted(self.team_scores(), key=lambda t: -t["score"])
        if teams:
            top = teams[0]
            self.system(f"🏆 Team {top['emoji']} {top['name']} wins with {top['score']} points!", kind="good")
        self.push_state()

    def to_lobby(self, why):
        self.phase = "lobby"
        self.deadline = None
        self.drawer = None
        self.word = None
        self.strokes = []
        self.round = 0
        for p in self.players.values():
            p.guessed = False
            p.turn_points = 0
        self.system(why)
        self.broadcast({"type": "clear"})
        self.push_state()

    def guessers(self):
        return [p for pid, p in self.players.items() if pid != self.drawer]

    def check_all_guessed(self):
        active = [p for p in self.guessers() if p.connected]
        if active and all(p.guessed for p in active):
            self.end_turn("Everyone guessed it!", played=True)
            return True
        return False

    def maybe_hint(self, now):
        letters = [i for i, c in enumerate(self.word) if c.isalnum()]
        n_hints = min(3, len(letters) // 3)
        done = 1 - (self.deadline - now) / self.draw_time
        changed = False
        while self.hints_given < n_hints and done >= (self.hints_given + 1) / (n_hints + 1):
            hidden = [i for i in letters if i not in self.revealed]
            if len(hidden) <= 1:
                break
            self.revealed.add(random.choice(hidden))
            self.hints_given += 1
            changed = True
        if changed:
            self.push_state()

    def remove(self, pid, removed=False):
        p = self.players.pop(pid)
        if p.q is not None:
            p.q.put(None)
        self.system(f"{p.name} was removed by the host" if removed else f"{p.name} left the room", kind="leave")
        if self.host == pid:
            self.host = next(iter(self.players), None)
        if pid == self.drawer and self.phase in ("choosing", "drawing"):
            self.end_turn(f"{p.name} was removed while drawing." if removed else f"{p.name} left while drawing.")
        elif self.phase == "drawing":
            self.check_all_guessed()
        self.push_state()

    def tick(self):
        now = time.time()
        for pid, p in list(self.players.items()):
            if not p.connected and now - p.left_at > GRACE:
                self.remove(pid)
        if self.phase not in ("lobby", "game_over") and len(self.players) < 2:
            return self.to_lobby("Not enough players, so we're back in the lobby.")
        if self.deadline is None:
            return
        if self.phase == "choosing" and now >= self.deadline:
            self.choose(random.choice(self.choices))  # drawer didn't pick in time
        elif self.phase == "drawing":
            if now >= self.deadline:
                self.end_turn("Time's up!", played=True)
            else:
                self.maybe_hint(now)
        elif self.phase == "turn_end" and now >= self.deadline:
            self.next_turn()


# ---------- actions (called with LOCK held; return an error string or None) ----------

def act_start(room, p, data):
    if p.id != room.host:
        return "Only the host can start the game"
    if room.phase not in ("lobby", "game_over"):
        return "The game is already running"
    if len(room.players) < 2:
        return "You need at least 2 players"
    try:
        rounds = max(1, min(10, int(data.get("rounds", room.rounds))))
        draw_time = max(30, min(180, int(data.get("drawTime", room.draw_time))))
    except (TypeError, ValueError):
        return "Bad settings"
    room.start_game(rounds, draw_time)


def act_choose(room, p, data):
    if room.phase != "choosing" or p.id != room.drawer:
        return "Not your turn to choose"
    choice = next((c for c in room.choices if c["word"] == data.get("word")), None)
    if not choice:
        return "Pick one of the offered words"
    room.choose(choice, blind=data.get("blind") is True)


def valid_op(o):
    if not (isinstance(o, list) and len(o) == 7):
        return False
    sid, x0, y0, x1, y1, color, width = o
    nums = (x0, y0, x1, y1, width)
    return (isinstance(sid, int) and all(isinstance(n, (int, float)) for n in nums)
            and isinstance(color, str) and COLOR_RE.match(color) and 1 <= width <= 60
            and all(-50 <= n <= 850 for n in (x0, y0, x1, y1)))


def act_draw(room, p, data):
    if room.phase != "drawing" or p.id != room.drawer:
        return "You're not drawing"
    ops = [o for o in (data.get("ops") or [])[:500] if valid_op(o)]
    if not ops or len(room.strokes) > 40000:
        return None
    room.strokes.extend(ops)
    room.broadcast({"type": "draw", "ops": ops}, only=lambda q: q.id != p.id)


def act_undo(room, p, data):
    if room.phase != "drawing" or p.id != room.drawer:
        return "You're not drawing"
    if room.strokes:
        sid = room.strokes[-1][0]
        room.strokes = [o for o in room.strokes if o[0] != sid]
        room.broadcast({"type": "strokes", "ops": room.strokes})


def act_clear(room, p, data):
    if room.phase != "drawing" or p.id != room.drawer:
        return "You're not drawing"
    room.strokes = []
    room.broadcast({"type": "clear"})


def act_chat(room, p, data):
    text = clean_text(data.get("text"), 100)
    if not text:
        return None
    frozen_for = p.frozen_until - time.time()
    if room.phase == "drawing" and frozen_for > 0 and p.id != room.drawer and not p.guessed:
        return f"You're frozen 🧊 for {int(frozen_for) + 1} more seconds"
    if room.phase == "drawing" and room.word:
        in_the_know = lambda q: q.id == room.drawer or q.guessed
        if in_the_know(p):
            # Players who already know the word only chat among themselves.
            room.broadcast({"type": "chat", "kind": "secret", "name": p.name, "color": p.color,
                            "text": text}, only=in_the_know)
            return None
        guess, answer = norm(text), norm(room.word)
        if guess == answer:
            remaining = max(0.0, room.deadline - time.time())
            mult = LEVELS.get(room.level, 1.0)
            base = 50 + 450 * remaining / room.draw_time   # faster guesses score more
            p.streak += 1
            streak_mult = streak_bonus(p.streak)
            pts = int(round(base * mult * streak_mult))    # harder words and streaks multiply it
            p.score += pts
            p.turn_points = pts
            p.guessed = True
            drawer = room.players.get(room.drawer)
            if drawer:
                bonus = int(round((25 + base / 4) * mult * (BLIND_MULT if room.blind else 1)))
                drawer.score += bonus
                drawer.turn_points += bonus
            text = f"{p.name} guessed the word! ✨"
            if p.streak >= 2:
                text += f" 🔥 {p.streak} in a row ({streak_mult:g}× streak bonus)"
            room.broadcast({"type": "chat", "kind": "correct", "pid": p.id, "streak": p.streak, "text": text})
            if not room.check_all_guessed():
                room.push_state()
            return None
        allowed_typos = 2 if len(answer) >= 8 else 1
        if len(answer) >= 4 and edit_distance(guess, answer) <= allowed_typos:
            # Near-misses stay private so they don't give the answer away.
            p.send({"type": "chat", "kind": "msg", "name": p.name, "color": p.color, "text": text})
            p.send({"type": "chat", "kind": "close", "text": f"“{text}” is close! Only you can see this guess."})
            return None
        room.broadcast({"type": "chat", "kind": "msg", "name": p.name, "color": p.color, "text": text})
        return None
    room.broadcast({"type": "chat", "kind": "msg", "name": p.name, "color": p.color, "text": text})


def act_kick(room, p, data):
    if p.id != room.host:
        return "Only the host can remove players"
    target = room.players.get(data.get("target"))
    if not target or target.id == p.id:
        return "That player can't be removed"
    target.send({"type": "kicked"})
    room.remove(target.id, removed=True)


def act_vote(room, p, data):
    """Gallery vote: one per category; voting for the same drawing again takes it back."""
    if room.phase != "game_over":
        return "Voting opens when the game ends"
    cat = data.get("category")
    if cat not in VOTE_CATEGORIES:
        return "Unknown vote"
    drawing = next((d for d in room.gallery if d["id"] == data.get("id")), None)
    if not drawing:
        return "That drawing isn't in the gallery"
    if drawing["drawer"] == p.id:
        return "You can't vote for your own drawing"
    if room.votes[cat].get(p.id) == drawing["id"]:
        del room.votes[cat][p.id]
    else:
        room.votes[cat][p.id] = drawing["id"]
    room.push_state()


def act_teams(room, p, data):
    """Host turns teams mode on (2-4 teams) or off; everyone is shuffled into balanced teams."""
    if p.id != room.host:
        return "Only the host can set up teams"
    if room.phase not in ("lobby", "game_over"):
        return "Set up teams between games"
    try:
        count = int(data.get("count", 0))
    except (TypeError, ValueError):
        return "Bad team count"
    if count not in (0, 2, 3, 4):
        return "Pick 2, 3 or 4 teams"
    room.teams_count = count
    room.assign_teams()
    if count:
        room.system(f"Teams are set! {count} teams, shuffled at random.", kind="good")
    room.push_state()


def act_join_team(room, p, data):
    if not room.teams_count:
        return "Teams mode is off"
    if room.phase not in ("lobby", "game_over"):
        return "You can switch teams between games"
    team = data.get("team")
    if not isinstance(team, int) or not 0 <= team < room.teams_count:
        return "That team doesn't exist"
    p.team = team
    room.push_state()


def act_buy(room, p, data):
    """Sabotage shop: hint (extra letter for you), fog (blur a rival), freeze (a rival can't guess)."""
    item = data.get("item")
    if item not in SHOP:
        return "That's not in the shop"
    if room.phase != "drawing" or not room.word:
        return "The shop is open while someone is drawing"
    if p.bought_turn == room.turn_id:
        return "One shop item per turn"
    cost = SHOP[item]["cost"]
    if p.score < cost:
        return f"You need {cost} points for that"

    if item == "hint":
        if p.id == room.drawer or p.guessed:
            return "You already know the word"
        letters = [i for i, c in enumerate(room.word) if c.isalnum()]
        hidden = [i for i in letters if i not in room.revealed and i not in p.extra_revealed]
        if len(hidden) <= 1:
            return "No more letters to reveal"
        p.extra_revealed.add(random.choice(hidden))
        message = f"🔍 {p.name} bought a hint."
    else:
        target = room.players.get(data.get("target"))
        if not target or target.id == p.id:
            return "Pick another player"
        if room.teams_count and target.team == p.team:
            return f"{target.name} is on your team!"
        if target.guessed:
            return f"{target.name} already guessed it"
        secs = SHOP[item]["secs"]
        if item == "freeze":
            if target.id == room.drawer:
                return "The drawer can't be frozen"
            target.frozen_until = time.time() + secs
            message = f"🧊 {p.name} froze {target.name} for {secs} seconds!"
        else:
            target.send({"type": "effect", "kind": "fog", "by": p.name, "ms": secs * 1000})
            message = f"🌫️ {p.name} fogged {target.name}'s screen!"
        target.send({"type": "effect", "kind": "hit", "item": item, "by": p.name})

    p.score -= cost
    p.bought_turn = room.turn_id
    room.system(message, kind="good")
    room.push_state()


ACTIONS = {"start": act_start, "choose": act_choose, "draw": act_draw,
           "undo": act_undo, "clear": act_clear, "chat": act_chat, "kick": act_kick,
           "vote": act_vote, "teams": act_teams, "jointeam": act_join_team, "buy": act_buy}


def api_join(data):
    name = clean_text(data.get("name"), 20)
    if not name:
        return 400, {"error": "Pick a name first"}
    code = clean_text(data.get("room"), 8).upper()
    with LOCK:
        if code:
            room = ROOMS.get(code)
            if not room:
                return 404, {"error": f"No room with code {code}"}
        else:
            code = "".join(random.choice(CODE_ALPHABET) for _ in range(5))
            while code in ROOMS:
                code = "".join(random.choice(CODE_ALPHABET) for _ in range(5))
            room = ROOMS[code] = Room(code)
        pid = data.get("pid")
        if isinstance(pid, str) and pid in room.players:
            p = room.players[pid]
            p.name = name
        else:
            if len(room.players) >= MAX_PLAYERS:
                return 403, {"error": "That room is full"}
            used = {q.color for q in room.players.values()}
            color = next((c for c in AVATAR_COLORS if c not in used), random.choice(AVATAR_COLORS))
            p = Player(name, color)
            if room.teams_count:
                p.team = room.smallest_team()   # late joiners even out the teams
            room.players[p.id] = p
            if not room.host:
                room.host = p.id
        return 200, {"room": code, "pid": p.id}


MIME = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8", ".svg": "image/svg+xml",
        ".png": "image/png", ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/events":
            return self.events(parse_qs(url.query))
        if url.path == "/api/drawing":
            # Strokes for one gallery drawing, for players who didn't see it live.
            qs = parse_qs(url.query)
            with LOCK:
                room = ROOMS.get(qs.get("room", [""])[0].upper())
                p = room.players.get(qs.get("pid", [""])[0]) if room else None
                try:
                    want = int(qs.get("id", ["0"])[0])
                except ValueError:
                    want = 0
                d = next((d for d in room.gallery if d["id"] == want), None) if p else None
                ops = list(d["ops"]) if d else None
            if ops is None:
                return self.send_json(404, {"error": "Not found"})
            return self.send_json(200, {"ops": ops})
        path = "/index.html" if url.path == "/" else url.path
        full = os.path.normpath(os.path.join(PUBLIC, path.lstrip("/")))
        if not full.startswith(PUBLIC + os.sep) or not os.path.isfile(full):
            return self.send_json(404, {"error": "Not found"})
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        url = urlparse(self.path)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(min(length, 200_000)) or b"{}")
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, json.JSONDecodeError):
            return self.send_json(400, {"error": "Bad request"})
        if url.path == "/api/join":
            return self.send_json(*api_join(data))
        fn = ACTIONS.get(url.path.rsplit("/", 1)[-1]) if url.path.startswith("/api/") else None
        if not fn:
            return self.send_json(404, {"error": "Not found"})
        with LOCK:
            room = ROOMS.get(str(data.get("room", "")).upper())
            p = room.players.get(data.get("pid")) if room else None
            err = fn(room, p, data) if p else "You're not in this room"
        if err:
            self.send_json(404 if not p else 400, {"error": err})
        else:
            self.send_json(200, {"ok": True})

    def events(self, qs):
        code = qs.get("room", [""])[0].upper()
        pid = qs.get("pid", [""])[0]
        q = queue.Queue()
        with LOCK:
            room = ROOMS.get(code)
            p = room.players.get(pid) if room else None
            if p:
                if p.q is not None:
                    p.q.put(None)  # end any older stream for this player
                first = not p.announced
                p.q, p.connected, p.announced = q, True, True
                q.put({"type": "strokes", "ops": room.strokes})
                if first:
                    room.system(f"{p.name} joined the room", kind="join")
                room.push_state()
        if not p:
            return self.send_json(404, {"error": "Not in room"})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.close_connection = True
        try:
            self.wfile.write(b"retry: 2000\n\n")
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                if msg is None:
                    break
                self.wfile.write(b"data: " + json.dumps(msg).encode() + b"\n\n")
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with LOCK:
                if p.q is q:
                    p.q, p.connected, p.left_at = None, False, time.time()
                    if p.id in room.players:
                        room.push_state()


def ticker():
    while True:
        time.sleep(0.5)
        with LOCK:
            for code, room in list(ROOMS.items()):
                try:
                    room.tick()
                except Exception:
                    traceback.print_exc()
                if not room.players:
                    del ROOMS[code]


def main():
    threading.Thread(target=ticker, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    counts = ", ".join(f"{len(w)} {level}" for level, w in WORDS.items())
    print(f"🪄 Wiza Draw is running with {counts} words")
    print(f"   On this computer:  http://localhost:{PORT}")
    print(f"   For teammates on the same network:  {LAN_URL}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")


if __name__ == "__main__":
    main()
