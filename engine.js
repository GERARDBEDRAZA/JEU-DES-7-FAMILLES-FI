/* Moteur de règles du jeu des 7 familles connecté.
   Fonctions pures sur un objet d'état : il ne tourne que sur le téléphone de l'hôte.
   Utilisable dans le navigateur (window.Engine) et dans Node (module.exports). */
(function (root) {
  'use strict';

  const MAX_PLAYERS = 6;
  const FAMILY_SIZE = 6;

  function famOf(cardId) { return Number(cardId.split('-')[0]) - 1; }

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function dealCount(n) { return n <= 3 ? 7 : n <= 5 ? 6 : 5; }

  function newGame(room, host) {
    return {
      v: 1, room, hostId: host.id, gid: Date.now().toString(36),
      phase: 'lobby', seq: 0,
      players: [{ id: host.id, name: host.name }],
      hands: {}, posed: {}, deck: [], turn: null, pending: null,
      events: [], evSeq: 0, winner: null
    };
  }

  function bump(s) { s.seq++; }

  function pushEvent(s, ev) {
    s.evSeq++;
    ev.seq = s.evSeq;
    s.events.push(ev);
    if (s.events.length > 25) s.events.shift();
  }

  function player(s, id) { return s.players.find(p => p.id === id); }

  function addPlayer(s, id, name) {
    const p = player(s, id);
    if (p) { if (name && p.name !== name) { p.name = name; bump(s); } return { ok: true }; }
    if (s.phase !== 'lobby') return { ok: false, err: 'La partie a déjà commencé.' };
    if (s.players.length >= MAX_PLAYERS) return { ok: false, err: 'La partie est complète (6 joueurs).' };
    s.players.push({ id, name });
    bump(s);
    return { ok: true };
  }

  function removePlayer(s, id) {
    if (s.phase !== 'lobby' || id === s.hostId) return false;
    const i = s.players.findIndex(p => p.id === id);
    if (i < 0) return false;
    s.players.splice(i, 1);
    bump(s);
    return true;
  }

  function start(s, allCardIds, rng) {
    if (s.players.length < 2) return { ok: false, err: 'Il faut au moins 2 joueurs.' };
    s.gid = Date.now().toString(36) + Math.floor(rng() * 1e6).toString(36);
    s.deck = shuffle(allCardIds, rng);
    s.hands = {}; s.posed = {};
    s.events = []; s.evSeq = 0; s.pending = null; s.winner = null;
    const k = dealCount(s.players.length);
    s.players.forEach(p => { s.hands[p.id] = s.deck.splice(0, k); s.posed[p.id] = []; });
    s.phase = 'play';
    s.turn = s.players[0].id;
    pushEvent(s, { type: 'start', actor: s.turn });
    s.players.forEach(p => checkPose(s, p.id));
    ensurePlayable(s);
    bump(s);
    return { ok: true };
  }

  /* Pose automatiquement les familles complètes d'un joueur. */
  function checkPose(s, pid) {
    const hand = s.hands[pid];
    for (let f = 0; f < 7; f++) {
      const inFam = hand.filter(c => famOf(c) === f);
      if (inFam.length === FAMILY_SIZE) {
        s.hands[pid] = s.hands[pid].filter(c => famOf(c) !== f);
        s.posed[pid].push(f);
        pushEvent(s, { type: 'posed', actor: pid, fam: f });
      }
    }
  }

  function totalPosed(s) { return Object.values(s.posed).reduce((a, l) => a + l.length, 0); }

  function finish(s) {
    s.phase = 'end';
    s.turn = null;
    s.pending = null;
    const ranking = s.players
      .map(p => ({ id: p.id, n: s.posed[p.id].length }))
      .sort((a, b) => b.n - a.n);
    const best = ranking[0].n;
    s.winner = ranking.filter(r => r.n === best).map(r => r.id);
    pushEvent(s, { type: 'end', winners: s.winner });
  }

  /* Le joueur dont c'est le tour doit avoir des cartes : sinon il pioche, ou on passe. */
  function ensurePlayable(s) {
    if (totalPosed(s) >= 7) { finish(s); return; }
    for (let guard = 0; guard < s.players.length + 1; guard++) {
      const hand = s.hands[s.turn];
      if (hand.length > 0 && s.players.some(p => p.id !== s.turn && s.hands[p.id].length > 0)) return;
      if (hand.length === 0 && s.deck.length > 0) {
        hand.push(s.deck.shift());
        pushEvent(s, { type: 'refill', actor: s.turn });
        checkPose(s, s.turn);
        if (totalPosed(s) >= 7) { finish(s); return; }
        if (s.hands[s.turn].length > 0 && s.players.some(p => p.id !== s.turn && s.hands[p.id].length > 0)) return;
      }
      if (s.players.every(p => s.hands[p.id].length === 0) && s.deck.length === 0) { finish(s); return; }
      advance(s);
    }
    finish(s);
  }

  function advance(s) {
    const i = s.players.findIndex(p => p.id === s.turn);
    s.turn = s.players[(i + 1) % s.players.length].id;
  }

  function nextTurn(s) {
    advance(s);
    ensurePlayable(s);
    if (s.phase === 'play') pushEvent(s, { type: 'turn', actor: s.turn });
  }

  function canAsk(s, pid, target, card) {
    if (s.phase !== 'play') return 'La partie n’est pas en cours.';
    if (s.pending) return 'Une demande est déjà en cours.';
    if (s.turn !== pid) return 'Ce n’est pas ton tour.';
    if (!player(s, target) || target === pid) return 'Joueur inconnu.';
    if (!s.hands[target].length) return 'Ce joueur n’a plus de cartes.';
    const f = famOf(card);
    if (!s.hands[pid].some(c => famOf(c) === f)) return 'Tu dois avoir au moins une carte de cette famille.';
    if (s.hands[pid].includes(card)) return 'Tu as déjà cette carte.';
    return null;
  }

  /* kit = { cartes: [{id, args:[…]}] } — sert à fabriquer le quiz d'arguments. */
  function ask(s, secret, kit, pid, target, card, rng) {
    const err = canAsk(s, pid, target, card);
    if (err) return { ok: false, err };
    if (s.hands[target].includes(card)) {
      const c = kit.cartes.find(x => x.id === card);
      const good = c.args[Math.floor(rng() * c.args.length)];
      const others = shuffle(kit.cartes.filter(x => famOf(x.id) !== famOf(card)), rng).slice(0, 2)
        .map(x => x.args[Math.floor(rng() * x.args.length)]);
      const options = shuffle([good, ...others], rng);
      secret.correct = options.indexOf(good);
      secret.goodText = good;
      s.pending = { asker: pid, target, card, options };
      pushEvent(s, { type: 'ask', actor: pid, target, card, has: true });
    } else {
      pushEvent(s, { type: 'ask', actor: pid, target, card, has: false });
      if (!s.deck.length) {
        pushEvent(s, { type: 'nodeck', actor: pid, target, card });
        nextTurn(s);
      } else {
        const d = s.deck.shift();
        s.hands[pid].push(d);
        if (d === card) {
          pushEvent(s, { type: 'goodDraw', actor: pid, card });
          checkPose(s, pid);
          ensurePlayable(s);
        } else {
          pushEvent(s, { type: 'draw', actor: pid, target, card });
          checkPose(s, pid);
          nextTurn(s);
        }
      }
    }
    bump(s);
    return { ok: true };
  }

  function answer(s, secret, pid, choice) {
    const p = s.pending;
    if (!p || p.asker !== pid || s.phase !== 'play') return { ok: false, err: 'Pas de question en cours.' };
    const right = Number(choice) === secret.correct;
    const ev = { type: right ? 'won' : 'missed', actor: pid, target: p.target, card: p.card, good: secret.goodText };
    s.pending = null;
    secret.correct = null; secret.goodText = null;
    if (right) {
      s.hands[p.target] = s.hands[p.target].filter(c => c !== p.card);
      s.hands[pid].push(p.card);
      pushEvent(s, ev);
      checkPose(s, pid);
      ensurePlayable(s);
    } else {
      pushEvent(s, ev);
      nextTurn(s);
    }
    bump(s);
    return { ok: true, right };
  }

  /* L'hôte peut passer le tour d'un joueur absent. */
  function skip(s, secret) {
    if (s.phase !== 'play') return { ok: false };
    const who = s.turn;
    s.pending = null;
    if (secret) { secret.correct = null; secret.goodText = null; }
    pushEvent(s, { type: 'skip', actor: who });
    nextTurn(s);
    bump(s);
    return { ok: true };
  }

  const Engine = { newGame, addPlayer, removePlayer, start, ask, answer, skip, canAsk, famOf, dealCount, MAX_PLAYERS };
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
