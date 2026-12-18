/* Moteur de règles — version « punchy ».
   Fonctions pures sur un objet d'état ; l'horloge (now) et le hasard (rng) sont injectés.
   Ne tourne que sur le téléphone de l'hôte. Navigateur : window.Engine ; Node : module.exports. */
(function (root) {
  'use strict';

  const MAX_PLAYERS = 6;
  const FAMILY_SIZE = 6;
  const DUEL_MS = 10000;   // durée du duel de dégaine
  const TURN_MS = 20000;   // chrono d'un tour
  const GRACE_MS = 700;
  const DEF_DELAY = 2000;  // la défense ne peut répondre qu'après 2 s : avantage à celui qui demande    // délai pour départager deux bonnes réponses quasi simultanées
  const POSE_PTS = 3;
  const MODES = {
    express: { label: 'Express', fams: 3, duree: '≈ 5 min' },
    standard: { label: 'Standard', fams: 5, duree: '≈ 10 min' },
    complete: { label: 'Complète', fams: 7, duree: '≈ 20 min' }
  };

  const famOf = id => Number(id.split('-')[0]) - 1;

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  /* Première phrase d'un argument : la « punchline » du duel. */
  function punch(text) {
    const re = /[.!?…](?=\s)/g;
    let m;
    while ((m = re.exec(text))) {
      if (m.index >= 35) { const t = text.slice(0, m.index + 1); return t.length > 170 ? t.slice(0, 165).replace(/\s+\S*$/, '') + '…' : t; }
    }
    return text.length > 170 ? text.slice(0, 165).replace(/\s+\S*$/, '') + '…' : text;
  }

  function newGame(room, host) {
    return {
      v: 2, room, hostId: host.id, gid: 'g' + Date.now().toString(36),
      phase: 'lobby', seq: 0, settings: { mode: 'express', chrono: true },
      players: [{ id: host.id, name: host.name }],
      hands: {}, posed: {}, scores: {}, streak: {}, known: {}, deck: [], fams: [],
      turn: null, turnDeadline: null, pending: null, events: [], evSeq: 0, winner: null
    };
  }

  const bump = s => { s.seq++; };
  function pushEvent(s, ev) { s.evSeq++; ev.seq = s.evSeq; s.events.push(ev); if (s.events.length > 30) s.events.shift(); }
  const player = (s, id) => s.players.find(p => p.id === id);

  function addPlayer(s, id, name) {
    const p = player(s, id);
    if (p) { if (name && p.name !== name) { p.name = name; bump(s); } return { ok: true }; }
    if (s.phase !== 'lobby') return { ok: false, err: 'La partie a déjà commencé.' };
    if (s.players.length >= MAX_PLAYERS) return { ok: false, err: 'La partie est complète (6 joueurs).' };
    s.players.push({ id, name }); bump(s);
    return { ok: true };
  }

  function removePlayer(s, id) {
    if (s.phase !== 'lobby' || id === s.hostId) return false;
    const i = s.players.findIndex(p => p.id === id);
    if (i < 0) return false;
    s.players.splice(i, 1); bump(s);
    return true;
  }

  function setSettings(s, patch) {
    if (s.phase === 'play') return;
    if (patch.mode && MODES[patch.mode]) s.settings.mode = patch.mode;
    if (typeof patch.chrono === 'boolean') s.settings.chrono = patch.chrono;
    bump(s);
  }

  /* Distribution : il reste au plus un tiers des cartes dans la pioche. */
  function dealCount(nCards, nPlayers) {
    return Math.max(3, Math.min(Math.floor(nCards / nPlayers), Math.ceil((2 * nCards / 3) / nPlayers)));
  }

  function start(s, kit, rng, now) {
    if (s.players.length < 2) return { ok: false, err: 'Il faut au moins 2 joueurs.' };
    const nf = MODES[s.settings.mode].fams;
    s.fams = shuffle([0, 1, 2, 3, 4, 5, 6], rng).slice(0, nf).sort((a, b) => a - b);
    const ids = kit.cartes.filter(c => s.fams.includes(c.f)).map(c => c.id);
    s.gid = 'g' + now.toString(36) + Math.floor(rng() * 1e6).toString(36);
    s.deck = shuffle(ids, rng);
    s.hands = {}; s.posed = {}; s.scores = {}; s.streak = {}; s.known = {};
    s.events = []; s.evSeq = 0; s.pending = null; s.winner = null;
    const k = dealCount(ids.length, s.players.length);
    s.players.forEach(p => { s.hands[p.id] = s.deck.splice(0, k); s.posed[p.id] = []; s.scores[p.id] = 0; s.streak[p.id] = 0; });
    s.phase = 'play';
    pushEvent(s, { type: 'start', fams: s.fams.slice(), mode: s.settings.mode });
    s.players.forEach(p => checkPose(s, p.id));
    s.turn = s.players[0].id;
    ensurePlayable(s);
    if (s.phase === 'play') beginTurn(s, now);
    bump(s);
    return { ok: true };
  }

  function checkPose(s, pid) {
    for (const f of s.fams) {
      if (s.hands[pid].filter(c => famOf(c) === f).length === FAMILY_SIZE) {
        s.hands[pid] = s.hands[pid].filter(c => famOf(c) !== f);
        s.posed[pid].push(f);
        s.scores[pid] += POSE_PTS;
        for (const id in s.known) if (famOf(id) === f) delete s.known[id];
        pushEvent(s, { type: 'posed', actor: pid, fam: f, pts: POSE_PTS });
      }
    }
  }

  const totalPosed = s => Object.values(s.posed).reduce((a, l) => a + l.length, 0);
  const canPlay = (s, pid) => s.hands[pid].length > 0 && s.players.some(p => p.id !== pid && s.hands[p.id].length > 0);

  function finish(s) {
    s.phase = 'end'; s.turn = null; s.pending = null; s.turnDeadline = null;
    const rank = s.players.map(p => ({ id: p.id, sc: s.scores[p.id], f: s.posed[p.id].length }))
      .sort((a, b) => b.sc - a.sc || b.f - a.f);
    s.winner = rank.filter(r => r.sc === rank[0].sc && r.f === rank[0].f).map(r => r.id);
    pushEvent(s, { type: 'end', winners: s.winner });
  }

  function ensurePlayable(s) {
    if (totalPosed(s) >= s.fams.length) { finish(s); return; }
    for (let guard = 0; guard <= s.players.length; guard++) {
      if (canPlay(s, s.turn)) return;
      if (s.hands[s.turn].length === 0 && s.deck.length > 0) {
        s.hands[s.turn].push(s.deck.shift());
        pushEvent(s, { type: 'refill', actor: s.turn });
        checkPose(s, s.turn);
        if (totalPosed(s) >= s.fams.length) { finish(s); return; }
        if (canPlay(s, s.turn)) return;
      }
      if (s.deck.length === 0 && s.players.filter(p => s.hands[p.id].length).length < 2) { finish(s); return; }
      advance(s);
    }
    finish(s);
  }

  function advance(s) {
    const i = s.players.findIndex(p => p.id === s.turn);
    s.turn = s.players[(i + 1) % s.players.length].id;
  }

  function beginTurn(s, now) {
    s.turnDeadline = s.settings.chrono ? now + TURN_MS : null;
    pushEvent(s, { type: 'turn', actor: s.turn });
  }

  function nextTurn(s, now) {
    advance(s);
    ensurePlayable(s);
    if (s.phase === 'play') beginTurn(s, now);
  }

  function replay(s, now) {
    ensurePlayable(s);
    if (s.phase === 'play') beginTurn(s, now);
  }

  function canAsk(s, pid, target, card) {
    if (s.phase !== 'play') return 'La partie n’est pas en cours.';
    if (s.pending) return 'Un duel est en cours.';
    if (s.turn !== pid) return 'Ce n’est pas ton tour.';
    if (!player(s, target) || target === pid) return 'Joueur inconnu.';
    if (!s.hands[target].length) return 'Ce joueur n’a plus de cartes.';
    if (!s.fams.includes(famOf(card))) return 'Cette famille n’est pas en jeu.';
    if (!s.hands[pid].some(c => famOf(c) === famOf(card))) return 'Tu dois avoir au moins une carte de cette famille.';
    if (s.hands[pid].includes(card)) return 'Tu as déjà cette carte.';
    return null;
  }

  function ask(s, secret, kit, pid, target, card, rng, now) {
    const err = canAsk(s, pid, target, card);
    if (err) return { ok: false, err };
    if (s.hands[target].includes(card)) {
      const c = kit.cartes.find(x => x.id === card);
      const gi = Math.floor(rng() * c.args.length);
      const good = c.args[gi];
      const pool = shuffle(kit.cartes.filter(x => x.f !== c.f), rng).slice(0, 2);
      const opts = shuffle([{ t: punch(good), ok: true }, ...pool.map(x => ({ t: punch(x.args[Math.floor(rng() * x.args.length)]), ok: false }))], rng);
      secret.correct = opts.findIndex(o => o.ok);
      secret.good = good;
      secret.ms = {};
      s.pending = { asker: pid, target, card, options: opts.map(o => o.t), start: now, deadline: now + DUEL_MS, status: {}, firstOk: null };
      s.turnDeadline = null;
      pushEvent(s, { type: 'duel', actor: pid, target, card });
    } else {
      pushEvent(s, { type: 'miss', actor: pid, target, card });
      if (!s.deck.length) { pushEvent(s, { type: 'nodeck', actor: pid }); nextTurn(s, now); }
      else {
        const d = s.deck.shift();
        s.hands[pid].push(d);
        if (d === card) {
          s.known[d] = pid;
          pushEvent(s, { type: 'goodDraw', actor: pid, card: d });
          checkPose(s, pid);
          replay(s, now);
        } else {
          pushEvent(s, { type: 'draw', actor: pid, target, card });
          checkPose(s, pid);
          nextTurn(s, now);
        }
      }
    }
    bump(s);
    return { ok: true };
  }

  /* ms = temps de réaction mesuré sur le téléphone du joueur (départage équitable malgré le réseau). */
  function answer(s, secret, pid, choice, ms, now) {
    const p = s.pending;
    if (!p || s.phase !== 'play' || (pid !== p.asker && pid !== p.target) || p.status[pid]) return { ok: false };
    const ok = Number(choice) === secret.correct;
    p.status[pid] = ok ? 'ok' : 'ko';
    secret.ms[pid] = Math.max(0, Math.min(DUEL_MS, Number(ms) || DUEL_MS));
    if (ok && p.firstOk == null) p.firstOk = now;
    // si celui qui demande trouve, la défense (handicapée de 2 s) ne peut plus le battre : inutile d'attendre
    if (ok && pid === p.asker && !p.status[p.target]) p.firstOk = now - GRACE_MS;
    if (p.status[p.asker] && p.status[p.target]) resolve(s, secret, null, now);
    bump(s);
    return { ok: true, right: ok };
  }

  function resolve(s, secret, rng, now) {
    const p = s.pending;
    rng = rng || Math.random;
    // temps mesurés depuis l'ouverture du duel ; la défense ne peut pas descendre sous DEF_DELAY
    const t = id => id === p.target ? Math.max(DEF_DELAY, secret.ms[id]) : secret.ms[id];
    const okers = [p.asker, p.target].filter(id => p.status[id] === 'ok').sort((a, b) => t(a) - t(b));
    const winner = okers[0] || null;
    const base = { actor: p.asker, target: p.target, card: p.card, good: secret.good, ms: Object.assign({}, secret.ms) };
    s.pending = null;
    secret.correct = null; secret.good = null; secret.ms = {};
    if (winner === p.asker) {
      const pts = s.streak[p.asker] >= 1 ? 2 : 1;
      s.hands[p.target] = s.hands[p.target].filter(c => c !== p.card);
      s.hands[p.asker].push(p.card);
      s.known[p.card] = p.asker;
      s.scores[p.asker] += pts; s.streak[p.asker]++; s.streak[p.target] = 0;
      pushEvent(s, Object.assign(base, { type: 'duelWon', pts, combo: pts > 1 }));
      checkPose(s, p.asker);
      replay(s, now);
    } else if (winner === p.target) {
      const pts = s.streak[p.target] >= 1 ? 2 : 1;
      s.known[p.card] = p.target;
      let stolen = null;
      // vol seulement si celui qui demande n'a pas trouvé le bon argument
      if (p.status[p.asker] !== 'ok' && s.hands[p.asker].length) {
        stolen = s.hands[p.asker][Math.floor(rng() * s.hands[p.asker].length)];
        s.hands[p.asker] = s.hands[p.asker].filter(c => c !== stolen);
        s.hands[p.target].push(stolen);
        s.known[stolen] = p.target;
      }
      s.scores[p.target] += pts; s.streak[p.target]++; s.streak[p.asker] = 0;
      pushEvent(s, Object.assign(base, { type: 'duelDef', pts, combo: pts > 1, stolen }));
      checkPose(s, p.target);
      nextTurn(s, now);
    } else {
      s.known[p.card] = p.target;
      s.streak[p.asker] = 0; s.streak[p.target] = 0;
      pushEvent(s, Object.assign(base, { type: 'duelNone' }));
      nextTurn(s, now);
    }
  }

  /* À appeler régulièrement par l'hôte : clôt les duels et applique le chrono. */
  function tick(s, secret, rng, now) {
    if (s.phase !== 'play') return false;
    const p = s.pending;
    if (p) {
      if ((p.firstOk != null && now >= p.firstOk + GRACE_MS) || now >= p.deadline + 800) {
        resolve(s, secret, rng, now); bump(s); return true;
      }
      return false;
    }
    if (s.turnDeadline && now > s.turnDeadline + 600) {
      pushEvent(s, { type: 'timeout', actor: s.turn });
      nextTurn(s, now); bump(s); return true;
    }
    return false;
  }

  function skip(s, secret, now) {
    if (s.phase !== 'play') return { ok: false };
    const who = s.turn;
    s.pending = null;
    if (secret) { secret.correct = null; secret.good = null; secret.ms = {}; }
    pushEvent(s, { type: 'skip', actor: who });
    nextTurn(s, now); bump(s);
    return { ok: true };
  }

  const Engine = { newGame, addPlayer, removePlayer, setSettings, start, ask, answer, tick, skip, canAsk, famOf, punch, dealCount, MODES, MAX_PLAYERS, DUEL_MS, TURN_MS, DEF_DELAY };
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
