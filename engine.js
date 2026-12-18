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
  const FAV_BONUS = 2;      // bonus de départ du favori
  const ANTI_FAV = 1;       // point de plus pour un duel gagné contre le favori
  const WARMUP_MS = 75000;  // durée max du quiz d'échauffement
  const RIC_MS = 15000;     // durée du vote du référendum révocatoire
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
      v: 3, room, hostId: host.id, gid: 'g' + Date.now().toString(36),
      phase: 'lobby', seq: 0, settings: { mode: 'express', chrono: true },
      players: [{ id: host.id, name: host.name }],
      hands: {}, posed: {}, scores: {}, streak: {}, known: {}, deck: [], fams: [],
      turn: null, turnDeadline: null, pending: null, events: [], evSeq: 0, winner: null,
      favori: null, favReason: null, ranking: null, palmares: {}, lastWinner: null,
      vote: null, suspended: {}, ricUsed: {}, warmup: null
    };
  }

  const bump = s => { s.seq++; };
  function pushEvent(s, ev) { s.evSeq++; ev.seq = s.evSeq; s.events.push(ev); if (s.events.length > 30) s.events.shift(); }
  const player = (s, id) => s.players.find(p => p.id === id);

  function addPlayer(s, id, name) {
    const p = player(s, id);
    if (p) { if (name && p.name !== name) { p.name = name; bump(s); } return { ok: true }; }
    // on peut encore rejoindre pendant l'échauffement (même questions, même chrono)
    if (s.phase !== 'lobby' && s.phase !== 'warmup') return { ok: false, err: 'La partie a déjà commencé.' };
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
    s.vote = null; s.suspended = {}; s.ricUsed = {}; s.warmup = null;
    const k = dealCount(ids.length, s.players.length);
    s.players.forEach(p => { s.hands[p.id] = s.deck.splice(0, k); s.posed[p.id] = []; s.scores[p.id] = 0; s.streak[p.id] = 0; });
    s.phase = 'play';
    pushEvent(s, { type: 'start', fams: s.fams.slice(), mode: s.settings.mode });
    // l'écharpe tricolore : vainqueur du quiz, sinon tenant du titre
    if (!(s.favori && player(s, s.favori))) {
      s.favori = s.lastWinner && player(s, s.lastWinner) ? s.lastWinner : null;
      s.favReason = s.favori ? 'champion' : null;
    }
    if (s.favori) {
      s.scores[s.favori] += FAV_BONUS;
      pushEvent(s, { type: 'crown', to: s.favori, reason: s.favReason, bonus: FAV_BONUS });
    }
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
        checkCrown(s);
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
    s.winner.forEach(id => { s.palmares[id] = (s.palmares[id] || 0) + 1; });
    s.lastWinner = s.winner.length === 1 ? s.winner[0] : null;
    s.vote = null; s.suspended = {};
    pushEvent(s, { type: 'end', winners: s.winner, favori: s.favori });
    s.favori = null; s.favReason = null;
  }

  function ensurePlayable(s) {
    if (totalPosed(s) >= s.fams.length) { finish(s); return; }
    for (let guard = 0; guard <= s.players.length * 4; guard++) {
      skipSuspended(s);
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

  /* Alternance démocratique : l'écharpe tricolore passe à qui prend la tête des intentions de vote (le score). */
  function checkCrown(s) {
    const order = s.players.map(p => p.id).sort((a, b) => s.scores[b] - s.scores[a]);
    const lead = order[0], second = order[1];
    if (!s.favori) {
      if (s.scores[lead] > s.scores[second]) { s.favori = lead; s.favReason = 'alternance'; pushEvent(s, { type: 'alternance', from: null, to: lead }); }
      return;
    }
    if (lead !== s.favori && s.scores[lead] > s.scores[s.favori]) {
      pushEvent(s, { type: 'alternance', from: s.favori, to: lead });
      s.favori = lead; s.favReason = 'alternance';
    }
  }

  /* Un joueur révoqué passe ses tours. */
  function skipSuspended(s) {
    for (let g = 0; g < s.players.length; g++) {
      const n = s.suspended[s.turn] || 0;
      if (!n) return;
      if (!s.players.some(p => p.id !== s.turn && !(s.suspended[p.id] > 0))) return;
      s.suspended[s.turn] = n - 1;
      pushEvent(s, { type: 'suspSkip', actor: s.turn, left: n - 1 });
      if (n - 1 === 0) pushEvent(s, { type: 'reinstated', actor: s.turn });
      advance(s);
    }
  }

  /* ── Échauffement : quiz commun, le meilleur devient favori ── */
  function startWarmup(s, questions, now) {
    if (s.players.length < 2) return { ok: false, err: 'Il faut au moins 2 joueurs.' };
    s.phase = 'warmup';
    s.gid = 'w' + now.toString(36);
    s.favori = null; s.favReason = null; s.ranking = null;
    s.warmup = { questions, deadline: now + WARMUP_MS, results: {} };
    bump(s);
    return { ok: true };
  }

  function quizDone(s, kit, pid, good, ms, rng, now) {
    if (s.phase !== 'warmup' || !player(s, pid) || s.warmup.results[pid]) return { ok: false };
    const n = s.warmup.questions.length;
    s.warmup.results[pid] = { good: Math.max(0, Math.min(n, Math.round(Number(good) || 0))), ms: Math.max(0, Math.min(WARMUP_MS, Number(ms) || WARMUP_MS)) };
    if (s.players.every(p => s.warmup.results[p.id])) finishWarmup(s, kit, rng, now);
    bump(s);
    return { ok: true };
  }

  function finishWarmup(s, kit, rng, now) {
    const res = s.warmup.results;
    s.ranking = s.players.map(p => ({ id: p.id, good: res[p.id] ? res[p.id].good : 0, ms: res[p.id] ? res[p.id].ms : WARMUP_MS + 1, n: s.warmup.questions.length }))
      .sort((a, b) => b.good - a.good || a.ms - b.ms);
    s.favori = s.ranking[0].id; s.favReason = 'quiz';
    start(s, kit, rng, now);
  }

  /* ── RIC révocatoire : suspendre le favori 1 à 3 tours ── */
  function canRic(s, pid) {
    if (s.phase !== 'play') return 'La partie n’est pas en cours.';
    if (s.pending) return 'Attends la fin du duel.';
    if (s.vote) return 'Un référendum est déjà en cours.';
    if (!s.favori) return 'Il n’y a pas encore de favori.';
    if (pid === s.favori) return 'Tu ne peux pas te révoquer toi-même.';
    if (s.ricUsed[pid]) return 'Tu as déjà lancé ton RIC dans cette partie.';
    if (s.suspended[s.favori] > 0) return 'Le favori est déjà suspendu.';
    return null;
  }

  function launchRic(s, pid, now) {
    const err = canRic(s, pid);
    if (err) return { ok: false, err };
    s.vote = { initiator: pid, target: s.favori, deadline: now + RIC_MS, ballots: {} };
    s.ricUsed[pid] = true;
    if (s.turnDeadline) s.turnDeadline += RIC_MS;
    pushEvent(s, { type: 'ric', actor: pid, target: s.favori });
    bump(s);
    return { ok: true };
  }

  function voteRic(s, pid, choice, now) {
    const v = s.vote;
    if (!v || pid === v.target || !player(s, pid) || v.ballots[pid] != null) return { ok: false };
    v.ballots[pid] = Math.max(0, Math.min(3, Math.round(Number(choice) || 0)));
    if (s.players.filter(p => p.id !== v.target).every(p => v.ballots[p.id] != null)) resolveVote(s, now);
    bump(s);
    return { ok: true };
  }

  function resolveVote(s, now) {
    const v = s.vote;
    const elig = s.players.filter(p => p.id !== v.target);
    const yes = elig.map(p => v.ballots[p.id] || 0).filter(x => x > 0).sort((a, b) => a - b);
    s.vote = null;
    if (yes.length * 2 > elig.length) {
      const n = yes[Math.floor((yes.length - 1) / 2)];
      s.suspended[v.target] = n;
      pushEvent(s, { type: 'revoked', actor: v.initiator, target: v.target, n, yes: yes.length, total: elig.length });
      if (s.turn === v.target && !s.pending) nextTurn(s, now);
    } else {
      pushEvent(s, { type: 'ricFail', actor: v.initiator, target: v.target, yes: yes.length, total: elig.length });
    }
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
    skipSuspended(s);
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
    if (s.vote) return 'Référendum en cours : attends le résultat.';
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
      if (s.suspended[target] > 0) { s.pending.status[target] = 'ko'; s.pending.susp = true; } // révoqué : il ne peut pas se défendre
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
    const fav = s.favori;
    const base = { actor: p.asker, target: p.target, card: p.card, good: secret.good, ms: Object.assign({}, secret.ms), fav };
    s.pending = null;
    secret.correct = null; secret.good = null; secret.ms = {};
    if (winner === p.asker) {
      const anti = p.target === fav ? ANTI_FAV : 0;
      const pts = (s.streak[p.asker] >= 1 ? 2 : 1) + anti;
      s.hands[p.target] = s.hands[p.target].filter(c => c !== p.card);
      s.hands[p.asker].push(p.card);
      s.known[p.card] = p.asker;
      s.scores[p.asker] += pts; s.streak[p.asker]++; s.streak[p.target] = 0;
      pushEvent(s, Object.assign(base, { type: 'duelWon', pts, combo: s.streak[p.asker] > 1, anti: !!anti }));
      checkCrown(s);
      checkPose(s, p.asker);
      replay(s, now);
    } else if (winner === p.target) {
      const anti = p.asker === fav ? ANTI_FAV : 0;
      const pts = (s.streak[p.target] >= 1 ? 2 : 1) + anti;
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
      pushEvent(s, Object.assign(base, { type: 'duelDef', pts, combo: s.streak[p.target] > 1, stolen, anti: !!anti }));
      checkCrown(s);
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
  function tick(s, secret, rng, now, kit) {
    if (s.phase === 'warmup') {
      if (now >= s.warmup.deadline + 500) { finishWarmup(s, kit, rng, now); bump(s); return true; }
      return false;
    }
    if (s.phase !== 'play') return false;
    if (s.vote) {
      if (now >= s.vote.deadline + 500) { resolveVote(s, now); bump(s); return true; }
      return false;
    }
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

  const Engine = { newGame, addPlayer, removePlayer, setSettings, start, ask, answer, tick, skip, canAsk, famOf, punch, dealCount,
    startWarmup, quizDone, canRic, launchRic, voteRic,
    MODES, MAX_PLAYERS, DUEL_MS, TURN_MS, DEF_DELAY, WARMUP_MS, RIC_MS, FAV_BONUS, ANTI_FAV };
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
