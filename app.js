/* Jeu des 7 familles connecté — application (affichage, salon, réseau). */
(function () {
  'use strict';

  const E = window.Engine;
  const KIT = window.KIT;
  const CARD = Object.fromEntries(KIT.cartes.map(c => [c.id, c]));
  const FAM = KIT.familles;
  const ALL_IDS = KIT.cartes.map(c => c.id);
  const $app = document.getElementById('app');
  const $overlay = document.getElementById('overlay');
  const $toasts = document.getElementById('toasts');

  /* ───────── utilitaires ───────── */
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const configured = !!(window.CONFIG && window.CONFIG.SUPABASE_URL && window.CONFIG.SUPABASE_ANON_KEY);
  // En mode test local, chaque onglet est un joueur distinct : identité par onglet (sessionStorage).
  const store = () => { try { return configured ? window.localStorage : window.sessionStorage; } catch (e) { return null; } };
  const load = (k, d) => { try { const v = store().getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const save = (k, v) => { try { store().setItem(k, JSON.stringify(v)); } catch (e) { /* stockage indisponible */ } };
  const del = k => { try { store().removeItem(k); } catch (e) { /* rien */ } };
  const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
  const roomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join('');
  const famName = f => FAM[f].nom;
  const famLabel = f => (f === 0 || f === 1 || f === 2 ? 'Famille des ' : 'Famille ') + FAM[f].nom;
  const vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* rien */ } };

  /* ───────── état local ───────── */
  let pid = load('7f-pid', null);
  if (!pid) { pid = rid(10); save('7f-pid', pid); }
  let me = load('7f-me', { name: '', room: null, host: false });
  if (!me.name) { try { me.name = localStorage.getItem('7f-name') || ''; } catch (e) { /* rien */ } }
  let S = null;            // dernier état reçu de l'hôte
  let ONLINE = {};         // pid → en ligne ?
  let HOST = null;         // { s, secret, seen } si je suis l'hôte
  let net = null;
  let netMode = null;
  let outbox = null;       // action en attente de confirmation
  let seenEv = -1;         // dernier événement affiché
  let seenGid = null;
  let sel = { target: null, fam: null, card: null };
  let beatTimer = null, joinedAt = 0, lastStateAt = 0;
  let refused = null;
  let wasIn = false;
  let wakeLock = null;

  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

  /* ───────── réseau ───────── */
  async function connect(room, onMsg) {
    if (configured && window.supabase) {
      const client = window.supabase.createClient(window.CONFIG.SUPABASE_URL, window.CONFIG.SUPABASE_ANON_KEY, {
        realtime: { params: { eventsPerSecond: 20 } }
      });
      const ch = client.channel('jeu7f-' + room, { config: { broadcast: { self: false } } });
      ch.on('broadcast', { event: 'm' }, ({ payload }) => onMsg(payload));
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Délai dépassé')), 12000);
        ch.subscribe(status => {
          if (status === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { clearTimeout(t); reject(new Error(status)); }
        });
      });
      netMode = 'online';
      return { send: m => ch.send({ type: 'broadcast', event: 'm', payload: m }), close: () => client.removeChannel(ch) };
    }
    const bc = new BroadcastChannel('jeu7f-' + room);
    bc.onmessage = e => onMsg(e.data);
    netMode = 'local';
    return { send: m => bc.postMessage(m), close: () => bc.close() };
  }

  function onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (HOST) { hostHandle(m); return; }
    if (m.t === 'state' && m.s && m.s.room === me.room) applyState(m.s, m.online || {});
    else if (m.t === 'refuse' && m.to === pid) { refused = String(m.err || 'Impossible de rejoindre.'); leave(refused); }
  }

  /* ───────── côté hôte ───────── */
  function hostHandle(m) {
    const s = HOST.s;
    if (typeof m.pid !== 'string') return;
    HOST.seen[m.pid] = Date.now();
    switch (m.t) {
      case 'hello': {
        const name = String(m.name || 'Joueur').slice(0, 20);
        const r = E.addPlayer(s, m.pid, name);
        if (!r.ok) { net.send({ t: 'refuse', to: m.pid, err: r.err }); return; }
        break;
      }
      case 'ask':
        E.ask(s, HOST.secret, KIT, m.pid, String(m.target), String(m.card), Math.random);
        break;
      case 'answer':
        E.answer(s, HOST.secret, m.pid, m.choice);
        break;
      case 'ping':
        return;
      default:
        return;
    }
    hostCommit();
  }

  function hostOnline() {
    const now = Date.now(), o = {};
    HOST.s.players.forEach(p => { o[p.id] = p.id === pid || (now - (HOST.seen[p.id] || 0)) < 25000; });
    return o;
  }

  function hostCommit() {
    save('7f-host-' + HOST.s.room, { s: HOST.s, secret: HOST.secret });
    const online = hostOnline();
    if (net) net.send({ t: 'state', s: HOST.s, online });
    applyState(HOST.s, online);
  }

  function hostAct(m) { m.pid = pid; hostHandle(m); }

  /* ───────── actions du joueur ───────── */
  function act(m) {
    if (HOST) { hostAct(m); return; }
    m.pid = pid;
    outbox = { m, seq: S ? S.seq : -1, tries: 0 };
    net && net.send(m);
  }

  /* ───────── réception d'état ───────── */
  function applyState(s, online) {
    if (!HOST && S && s.gid === S.gid && s.seq < S.seq) return;
    if (!HOST && !s.players.some(p => p.id === pid) && s.phase === 'lobby' && !wasIn) return; // ma demande n'est pas encore traitée
    const prev = S;
    const newGame = !prev || s.gid !== seenGid;
    S = s; ONLINE = online || {};
    lastStateAt = Date.now();
    if (outbox && s.seq !== outbox.seq) outbox = null;
    if (newGame) {
      seenGid = s.gid;
      // en arrivant (ou en revenant) en cours de partie, on ne rejoue pas l'historique
      seenEv = (!prev && s.phase !== 'lobby') ? s.evSeq : 0;
      sel = { target: null, fam: null, card: null };
    }
    const inGame = s.players.some(p => p.id === pid);
    if (inGame) wasIn = true;
    if (!inGame && !HOST && (wasIn || s.phase !== 'lobby')) {
      leave(wasIn ? 'L’hôte t’a retiré de la partie.' : 'Cette partie a déjà commencé sans toi.');
      return;
    }
    // nettoie une sélection devenue impossible
    if (s.phase === 'play') {
      const hand = s.hands[pid] || [];
      if (sel.card && hand.includes(sel.card)) sel.card = null;
      if (sel.fam != null && !hand.some(c => E.famOf(c) === sel.fam)) { sel.fam = null; sel.card = null; }
    }
    const fresh = s.events.filter(e => e.seq > seenEv);
    if (fresh.length) seenEv = fresh[fresh.length - 1].seq;
    render();
    fresh.forEach(showEvent);
    keepAwake(s.phase === 'play');
  }

  /* ───────── cycle de vie du salon ───────── */
  async function enterRoom(room, asHost) {
    me.room = room; me.host = !!asHost; save('7f-me', me);
    refused = null; wasIn = false; S = null; seenEv = -1; seenGid = null; joinedAt = Date.now();
    history.replaceState(null, '', location.pathname + '?room=' + room);
    renderWaiting('Connexion au salon ' + room + '…');
    try {
      net = await connect(room, onMessage);
    } catch (e) {
      renderWaiting('Connexion impossible (' + esc(e.message) + '). Vérifiez le réseau puis réessayez.', true);
      return;
    }
    if (asHost) {
      const saved = load('7f-host-' + room, null);
      if (saved && saved.s && saved.s.hostId === pid) HOST = { s: saved.s, secret: saved.secret || {}, seen: {} };
      else HOST = { s: E.newGame(room, { id: pid, name: me.name }), secret: {}, seen: {} };
      hostCommit();
    } else {
      net.send({ t: 'hello', pid, name: me.name });
    }
    clearInterval(beatTimer);
    beatTimer = setInterval(heartbeat, 4000);
  }

  function heartbeat() {
    if (!net) return;
    if (HOST) {
      HOST.beat = (HOST.beat || 0) + 1;
      if (HOST.beat % 2 === 0) net.send({ t: 'state', s: HOST.s, online: hostOnline() });
      return;
    }
    if (!S) { net.send({ t: 'hello', pid, name: me.name }); renderWaiting(Date.now() - joinedAt > 9000 ? 'Aucune partie trouvée pour le code ' + me.room + '. L’hôte doit garder le jeu ouvert sur son téléphone.' : 'Connexion au salon ' + me.room + '…', Date.now() - joinedAt > 9000); return; }
    if (outbox && outbox.tries < 6) { outbox.tries++; net.send(outbox.m); }
    net.send({ t: 'ping', pid });
    if (Date.now() - lastStateAt > 20000) net.send({ t: 'hello', pid, name: me.name });
  }

  function leave(msg) {
    clearInterval(beatTimer);
    if (net) { try { net.close(); } catch (e) { /* rien */ } }
    net = null; HOST = null; S = null; outbox = null;
    me.room = null; me.host = false; save('7f-me', me);
    history.replaceState(null, '', location.pathname);
    keepAwake(false);
    renderHome(msg);
  }

  async function keepAwake(on) {
    try {
      if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { wakeLock = null; }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (S && S.phase === 'play') keepAwake(true);
    if (net && !HOST) net.send({ t: 'hello', pid, name: me.name });
    if (HOST) hostCommit();
  });

  /* ───────── rendu : briques ───────── */
  const nameOf = id => { const p = S && S.players.find(x => x.id === id); return p ? p.name : '?'; };
  const who = id => id === pid ? 'Tu' : esc(nameOf(id));
  const whoObj = id => id === pid ? 'toi' : esc(nameOf(id));

  function famStyle(f) { const F = FAM[f]; return `--fc:${F.c};--fl:${F.cl};--fd:${F.cd}`; }

  function cardFull(c, opts) {
    opts = opts || {};
    const args = c.args.map(a => `<li class="${opts.good === a ? 'good' : ''}">${esc(a)}</li>`).join('');
    return `<article class="card" style="${famStyle(c.f)}">
      <header class="card-h"><span class="card-name">${esc(c.nom)}</span><span class="card-num">${c.n}</span><span class="card-fam">${esc(famLabel(c.f))}</span></header>
      <p class="card-idee">${esc(c.idee)}</p>
      <img class="card-img" src="img/${c.id}.webp" alt="" loading="lazy">
      ${opts.hideArgs ? '' : `<ul class="card-args">${args}</ul>`}
    </article>`;
  }

  function miniCard(id, extra) {
    const c = CARD[id];
    return `<button class="mini" style="${famStyle(c.f)}" data-act="view" data-card="${c.id}" ${extra || ''}>
      <img src="img/${c.id}.webp" alt="" loading="lazy"><span class="mini-n">${c.n}</span><span class="mini-name">${esc(c.nom)}</span></button>`;
  }

  function openModal(html, cls) {
    $overlay.innerHTML = `<div class="modal ${cls || ''}" role="dialog" aria-modal="true"><button class="close" data-act="close" aria-label="Fermer">✕</button>${html}</div>`;
    $overlay.hidden = false;
  }
  function closeModal() { $overlay.hidden = true; $overlay.innerHTML = ''; }

  function toast(html, cls, ms) {
    const el = document.createElement('div');
    el.className = 'toast ' + (cls || '');
    el.innerHTML = html;
    el.addEventListener('click', () => el.remove());
    $toasts.appendChild(el);
    while ($toasts.children.length > 3) $toasts.firstChild.remove();
    setTimeout(() => el.classList.add('out'), ms || 4200);
    setTimeout(() => el.remove(), (ms || 4200) + 400);
  }

  /* ───────── événements de partie ───────── */
  function showEvent(e) {
    const c = e.card ? CARD[e.card] : null;
    const cardTxt = c ? `<b>${esc(c.nom)}</b> (${esc(famName(c.f))})` : '';
    switch (e.type) {
      case 'start': toast('🃏 La partie commence ! ' + (e.actor === pid ? '<b>C’est toi qui ouvres.</b>' : 'Premier tour : <b>' + esc(nameOf(e.actor)) + '</b>'), 'info'); break;
      case 'turn':
        if (e.actor === pid) { toast('👉 <b>À toi de jouer !</b>', 'me'); vibrate([80, 60, 80]); }
        break;
      case 'ask':
        if (!e.has) break;
        if (e.target === pid) { toast(`🙋 <b>${esc(nameOf(e.actor))}</b> te demande ${cardTxt}. Tu l’as : il ou elle doit maintenant trouver le bon argument.`, 'me', 6000); vibrate(200); }
        else if (e.actor !== pid) toast(`${esc(nameOf(e.actor))} demande ${cardTxt} à ${esc(nameOf(e.target))} et doit trouver le bon argument.`, 'info');
        break;
      case 'draw':
        if (e.actor === pid) toast(`🂠 <b>Pioche !</b> ${esc(nameOf(e.target))} n’a pas ${cardTxt}.`, 'me');
        else toast(`🂠 ${esc(nameOf(e.actor))} a demandé ${cardTxt} à ${whoObj(e.target)} : <b>pioche !</b>`, 'info');
        break;
      case 'goodDraw':
        toast(`🍀 <b>Bonne pioche !</b> ${who(e.actor)} ${e.actor === pid ? 'as' : 'a'} tiré ${cardTxt} et ${e.actor === pid ? 'rejoues' : 'rejoue'}.`, 'good');
        break;
      case 'nodeck':
        toast(`La pioche est vide : le tour passe.`, 'info');
        break;
      case 'won':
      case 'missed': {
        const won = e.type === 'won';
        const title = won ? `✅ ${who(e.actor)} ${e.actor === pid ? 'as' : 'a'} dégainé le bon argument` : (e.actor === pid ? '❌ Raté, ce n’était pas le bon argument' : `❌ ${esc(nameOf(e.actor))} s’est trompé·e d’argument`);
        const sub = won ? `${cardTxt} passe ${e.actor === pid ? 'dans ta main' : 'chez ' + esc(nameOf(e.actor))}.` : `${cardTxt} reste ${e.target === pid ? 'dans ta main' : 'chez ' + esc(nameOf(e.target))}.`;
        if (e.actor === pid || e.target === pid) {
          openModal(`<div class="result ${won ? 'ok' : 'ko'}"><h2>${title}</h2><p>${sub}</p>
            <p class="label">Le bon argument face à « ${esc(c.idee)} » :</p><blockquote>${esc(e.good || '')}</blockquote>
            <button class="btn primary" data-act="close">Continuer</button></div>`, 'sheet');
          vibrate(won ? [60, 40, 60] : 300);
        } else toast(`${title}. ${sub}`, won ? 'good' : 'info', 5000);
        break;
      }
      case 'posed':
        toast(`🏆 <b>Famille complète !</b> ${who(e.actor)} ${e.actor === pid ? 'poses' : 'pose'} la ${esc(famLabel(e.fam).toLowerCase())}.`, 'good', 5500);
        if (e.actor === pid) vibrate([100, 50, 100, 50, 200]);
        break;
      case 'refill':
        if (e.actor === pid) toast('Ta main était vide : tu pioches une carte.', 'info');
        break;
      case 'skip':
        toast(`⏭ L’hôte a passé le tour de ${esc(nameOf(e.actor))}.`, 'info');
        break;
      case 'end': break;
    }
  }

  /* ───────── écrans ───────── */
  function renderWaiting(msg, withBack) {
    $app.innerHTML = `<section class="screen center"><div class="spinner" ${withBack ? 'hidden' : ''}></div><p class="wait">${esc(msg)}</p>
      ${withBack ? '<button class="btn" data-act="home">Retour à l’accueil</button><button class="btn primary" data-act="retry">Réessayer</button>' : ''}</section>`;
  }

  function renderHome(msg) {
    $app.innerHTML = `<section class="screen home">
      <img class="cover" src="img/cover.webp" alt="Le jeu des 7 familles">
      ${msg ? `<p class="alert">${esc(msg)}</p>` : ''}
      ${configured ? '' : `<p class="alert warn"><b>Mode test local.</b> Le salon en ligne n’est pas configuré (fichier <code>config.js</code>) : les joueurs doivent être des onglets du même navigateur.</p>`}
      <label class="field">Ton prénom<input id="name" maxlength="20" autocomplete="nickname" value="${esc(me.name)}" placeholder="ex. Camille"></label>
      ${urlRoom ? `<button class="btn primary big" data-act="join">Rejoindre la partie <b>${esc(urlRoom)}</b></button>
        <button class="btn" data-act="create">Créer une autre partie</button>` :
        `<button class="btn primary big" data-act="create">Créer une partie</button>
        <div class="join-row"><input id="code" maxlength="4" placeholder="CODE" autocapitalize="characters" autocomplete="off"><button class="btn" data-act="join">Rejoindre</button></div>`}
      <button class="btn ghost" data-act="cards">📚 Consulter les 42 cartes</button>
      <details class="rules"><summary>Règles du jeu</summary>
        <ol>
          <li>L’hôte crée la partie ; les autres scannent le QR code (2 à 6 joueurs).</li>
          <li>À ton tour, demande à un joueur une carte d’une famille dont tu as déjà au moins une carte.</li>
          <li>S’il l’a, tu dois <b>dégainer le bon argument</b> parmi trois pour la gagner, puis tu rejoues. Si tu te trompes, la carte reste chez lui et le tour passe.</li>
          <li>S’il ne l’a pas : « Pioche ! ». Si tu tires la carte demandée, tu rejoues.</li>
          <li>Une famille complète se pose automatiquement. Quand les 7 sont posées, celui qui en a le plus gagne.</li>
        </ol></details>
    </section>`;
  }

  function playersStrip() {
    return `<div class="players">${S.players.map(p => {
      const on = ONLINE[p.id] !== false;
      const n = (S.hands[p.id] || []).length, f = (S.posed[p.id] || []).length;
      return `<div class="pl ${S.turn === p.id ? 'turn' : ''} ${on ? '' : 'off'} ${p.id === pid ? 'me' : ''}">
        <span class="pl-name">${esc(p.name)}${p.id === pid ? ' (toi)' : ''}${p.id === S.hostId ? ' 👑' : ''}</span>
        <span class="pl-stats">🂠 ${n} · ★ ${f}</span></div>`;
    }).join('')}</div>`;
  }

  function renderLobby() {
    const url = location.origin + location.pathname + '?room=' + S.room;
    const isHost = !!HOST;
    $app.innerHTML = `<section class="screen lobby">
      <h1>Salle d’attente</h1>
      <p class="code-label">Code de la partie</p>
      <div class="code">${esc(S.room)}</div>
      <div class="qr" id="qr"></div>
      <p class="small">Les autres joueurs scannent ce QR code avec l’appareil photo de leur téléphone${netMode === 'local' ? ' — <b>mode test local : ouvre plutôt le lien dans un autre onglet</b>' : ''}.</p>
      <div class="row"><button class="btn" data-act="share">Partager le lien</button></div>
      <h2>Joueurs (${S.players.length}/6)</h2>
      <ul class="plist">${S.players.map(p => `<li><span>${esc(p.name)}${p.id === pid ? ' (toi)' : ''}${p.id === S.hostId ? ' 👑' : ''}</span>
        ${isHost && p.id !== pid ? `<button class="x" data-act="kick" data-id="${esc(p.id)}" aria-label="Retirer">✕</button>` : ''}</li>`).join('')}</ul>
      ${isHost ? `<button class="btn primary big" data-act="start" ${S.players.length < 2 ? 'disabled' : ''}>Lancer la partie</button>
        ${S.players.length < 2 ? '<p class="small">Il faut au moins 2 joueurs.</p>' : ''}` : '<p class="wait">En attente du lancement par l’hôte…</p>'}
      <button class="btn ghost" data-act="quit">Quitter</button>
    </section>`;
    const box = document.getElementById('qr');
    if (window.qrcode) {
      const q = window.qrcode(0, 'M'); q.addData(url); q.make();
      box.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    } else box.innerHTML = `<p class="small">${esc(url)}</p>`;
    box.dataset.url = url;
  }

  function askPanel() {
    const hand = S.hands[pid] || [];
    const p = S.pending;
    if (p) {
      const c = CARD[p.card];
      if (p.asker === pid) return `<div class="panel me"><p>Trouve le bon argument pour gagner <b>${esc(c.nom)}</b>…</p><button class="btn primary" data-act="quiz">Répondre</button></div>`;
      if (p.target === pid) return `<div class="panel me"><p><b>${esc(nameOf(p.asker))}</b> t’a demandé <b>${esc(c.nom)}</b> (${esc(famName(c.f))}). Tu l’as : on attend sa réponse.</p>
        <p class="small">À voix haute : « ${esc(c.idee)} »</p></div>`;
      return `<div class="panel"><p><b>${esc(nameOf(p.asker))}</b> a demandé <b>${esc(c.nom)}</b> (${esc(famName(c.f))}) à <b>${esc(nameOf(p.target))}</b>… réponse en cours.</p></div>`;
    }
    if (S.turn !== pid) {
      const off = ONLINE[S.turn] === false;
      return `<div class="panel"><p>Au tour de <b>${esc(nameOf(S.turn))}</b>${off ? ' (déconnecté·e)' : ''}.</p>
        ${HOST ? `<button class="btn ghost small-btn" data-act="skip">Passer son tour</button>` : ''}</div>`;
    }
    const others = S.players.filter(x => x.id !== pid);
    const sent = outbox && !HOST;
    if (sent) return `<div class="panel me ask"><h2>Demande envoyée…</h2><p class="small">Réponse dans un instant.</p></div>`;
    const fams = [...new Set(hand.map(E.famOf))].sort((a, b) => a - b);
    const crumbs = sel.fam == null ? '' : `<div class="crumbs">
        <button class="crumb" style="${famStyle(sel.fam)}" data-act="back1">${esc(famName(sel.fam))} ✎</button>
        ${sel.card ? `<button class="crumb" style="${famStyle(sel.fam)}" data-act="back2">${esc(CARD[sel.card].nom)} ✎</button>` : ''}</div>`;
    // Étape 1 : la famille
    if (sel.fam == null) {
      return `<div class="panel me ask" id="askpanel">
        <h2>À toi ! <span class="stepno">1/3</span></h2>
        <p class="q">Dans quelle famille veux-tu une carte ?</p>
        <div class="famgrid">${fams.map(f => {
          const k = hand.filter(c => E.famOf(c) === f).length;
          return `<button class="famtile" style="${famStyle(f)}" data-act="selF" data-f="${f}"><b>${esc(famName(f))}</b><span>tu en as ${k}/6</span></button>`;
        }).join('')}</div></div>`;
    }
    // Étape 2 : la carte
    if (!sel.card) {
      const missing = KIT.cartes.filter(c => c.f === sel.fam && !hand.includes(c.id));
      return `<div class="panel me ask" id="askpanel">
        <h2>À toi ! <span class="stepno">2/3</span></h2>${crumbs}
        <p class="q">Quelle carte demandes-tu ?</p>
        <div class="wanted">${missing.map(c => `<button class="want" style="${famStyle(c.f)}" data-act="selC" data-card="${c.id}">
          <img src="img/${c.id}.webp" alt=""><span><b>${esc(c.nom)}</b><br><small>${esc(c.idee)}</small></span></button>`).join('')}</div></div>`;
    }
    // Étape 3 : à qui — un appui envoie la demande
    return `<div class="panel me ask" id="askpanel">
      <h2>À toi ! <span class="stepno">3/3</span></h2>${crumbs}
      <p class="q">À qui demandes-tu ${esc(CARD[sel.card].nom.toLowerCase())} ?</p>
      <div class="whogrid">${others.map(o => {
        const n = (S.hands[o.id] || []).length;
        return `<button class="btn primary big who" data-act="askTo" data-id="${esc(o.id)}" ${n ? '' : 'disabled'}>${esc(o.name)}<small>${n ? n + ' carte' + (n > 1 ? 's' : '') : 'plus de cartes'}</small></button>`;
      }).join('')}</div></div>`;
  }

  function handView() {
    const hand = (S.hands[pid] || []).slice().sort();
    if (!hand.length) return `<p class="small">Ta main est vide.</p>`;
    const byFam = {};
    hand.forEach(id => { const f = E.famOf(id); (byFam[f] = byFam[f] || []).push(id); });
    return Object.keys(byFam).map(Number).sort((a, b) => a - b).map(f => `<div class="famrow" style="${famStyle(f)}">
      <div class="famrow-h"><span>${esc(famName(f))}</span><span>${byFam[f].length}/6</span></div>
      <div class="minis">${byFam[f].map(id => miniCard(id)).join('')}</div></div>`).join('');
  }

  function posedView() {
    const mine = S.posed[pid] || [];
    const all = S.players.filter(p => (S.posed[p.id] || []).length);
    if (!all.length) return '';
    return `<h2 class="sec">Familles posées</h2><div class="posed">${all.map(p => (S.posed[p.id] || []).map(f =>
      `<button class="posed-f" style="${famStyle(f)}" data-act="family" data-f="${f}"><b>${esc(famName(f))}</b><small>${esc(p.name)}${p.id === pid ? ' (toi)' : ''}</small></button>`).join('')).join('')}</div>
      ${mine.length ? '' : ''}`;
  }

  function renderGame() {
    $app.innerHTML = `<section class="screen game">
      <div class="topbar"><span class="room">Partie ${esc(S.room)}</span><span class="deck">Pioche : ${S.deck.length}</span>
        <button class="icon" data-act="cards" aria-label="Toutes les cartes">📚</button><button class="icon" data-act="menu" aria-label="Menu">⋯</button></div>
      ${playersStrip()}
      ${askPanel()}
      <h2 class="sec">Ma main <small>(touche une carte pour lire ses arguments)</small></h2>
      ${handView()}
      ${posedView()}
    </section>`;
    if (S.pending && S.pending.asker === pid && $overlay.hidden) openQuiz();
    if (!S.pending && document.getElementById('quiz')) closeModal();
  }

  function openQuiz() {
    const p = S.pending; if (!p) return;
    const c = CARD[p.card];
    openModal(`<div id="quiz" class="quiz" style="${famStyle(c.f)}">
      <p class="label">${esc(nameOf(p.target))} a ${esc(c.nom.toLowerCase())} !</p>
      <h2>${esc(c.nom)} ${esc(c.idee)}</h2>
      <img class="card-img" src="img/${c.id}.webp" alt="">
      <p class="label">Dégaine le bon argument :</p>
      ${p.options.map((o, i) => `<button class="opt" data-act="answer" data-i="${i}">${esc(o)}</button>`).join('')}
    </div>`, 'sheet');
  }

  function renderEnd() {
    $toasts.innerHTML = '';
    const rank = S.players.map(p => ({ p, n: (S.posed[p.id] || []).length })).sort((a, b) => b.n - a.n);
    const winners = S.winner || [];
    const iWon = winners.includes(pid);
    $app.innerHTML = `<section class="screen end">
      <h1>${iWon ? '🎉 Tu as gagné !' : 'Partie terminée'}</h1>
      <p>${winners.length > 1 ? 'Égalité entre ' + winners.map(id => esc(nameOf(id))).join(' et ') : 'Victoire de <b>' + esc(nameOf(winners[0])) + '</b>'} </p>
      <ol class="rank">${rank.map(r => `<li><b>${esc(r.p.name)}</b> — ${r.n} famille${r.n > 1 ? 's' : ''}
        <div class="dots">${(S.posed[r.p.id] || []).map(f => `<span class="dot" style="${famStyle(f)}" title="${esc(famName(f))}"></span>`).join('')}</div></li>`).join('')}</ol>
      ${HOST ? '<button class="btn primary big" data-act="replay">Rejouer avec les mêmes joueurs</button>' : '<p class="wait">L’hôte peut relancer une partie.</p>'}
      <button class="btn ghost" data-act="cards">📚 Revoir les 42 cartes</button>
      <button class="btn ghost" data-act="quit">Quitter</button>
    </section>`;
    keepAwake(false);
  }

  function render() {
    if (!me.room) { renderHome(); return; }
    if (!S) return;
    if (S.phase === 'lobby') renderLobby();
    else if (S.phase === 'play') renderGame();
    else renderEnd();
  }

  function focusAsk() {
    const el = document.getElementById('askpanel');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ───────── consultation des cartes ───────── */
  const norm = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const INDEX = KIT.cartes.map(c => ({ c, t: norm([c.nom, c.idee, famName(c.f), ...c.args].join(' ')) }));

  function openLibrary(f) {
    openModal(`<div class="lib"><h2>Les 42 cartes</h2>
      <input id="q" type="search" placeholder="Rechercher : retraite, SMIC, nucléaire…" autocomplete="off">
      <div class="chips" id="libf"><button class="chip ${f == null ? 'on' : ''}" data-act="libF" data-f="">Toutes</button>${FAM.map((F, i) =>
        `<button class="chip fam ${f === i ? 'on' : ''}" style="${famStyle(i)}" data-act="libF" data-f="${i}">${esc(F.nom)}</button>`).join('')}</div>
      <div id="libres"></div></div>`, 'full');
    $overlay.dataset.libf = f == null ? '' : String(f);
    document.getElementById('q').addEventListener('input', libRefresh);
    libRefresh();
  }

  function libRefresh() {
    const q = norm((document.getElementById('q') || {}).value || '').trim();
    const f = $overlay.dataset.libf === '' ? null : Number($overlay.dataset.libf);
    const words = q.split(/\s+/).filter(Boolean);
    const res = INDEX.filter(x => (f == null || x.c.f === f) && words.every(w => x.t.includes(w)));
    const box = document.getElementById('libres');
    if (!box) return;
    box.innerHTML = res.length ? res.map(x => `<button class="want" style="${famStyle(x.c.f)}" data-act="view" data-card="${x.c.id}">
      <span class="want-n">${x.c.n}</span><span><b>${esc(x.c.nom)}</b> <small>· ${esc(famName(x.c.f))}</small><br><small>${esc(x.c.idee)}</small></span></button>`).join('')
      : '<p class="small">Aucune carte ne correspond.</p>';
  }

  /* ───────── interactions ───────── */
  document.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-act]');
    if (!b) { if (ev.target === $overlay && !document.getElementById('quiz')) closeModal(); return; }
    const a = b.dataset.act;
    const nameInput = document.getElementById('name');
    const readName = () => {
      const n = (nameInput ? nameInput.value : me.name).trim().slice(0, 20);
      if (!n) { nameInput && nameInput.focus(); nameInput && nameInput.classList.add('err'); return null; }
      me.name = n; save('7f-me', me); try { localStorage.setItem('7f-name', n); } catch (e) { /* rien */ } return n;
    };
    switch (a) {
      case 'create': if (readName()) enterRoom(roomCode(), true); break;
      case 'join': {
        if (!readName()) return;
        const ci = document.getElementById('code');
        const code = (urlRoom || (ci ? ci.value : '')).toUpperCase().replace(/[^A-Z]/g, '');
        if (code.length !== 4) { ci && ci.classList.add('err'); ci && ci.focus(); return; }
        enterRoom(code, false); break;
      }
      case 'retry': if (me.room) enterRoom(me.room, me.host); break;
      case 'home': leave(); break;
      case 'quit':
        if (confirm(HOST && S && S.phase === 'play' ? 'Tu es l’hôte : si tu quittes, la partie s’arrête pour tout le monde. Quitter ?' : 'Quitter la partie ?')) {
          if (HOST) del('7f-host-' + HOST.s.room);
          leave();
        }
        break;
      case 'share': {
        const url = document.getElementById('qr').dataset.url;
        if (navigator.share) { try { await navigator.share({ title: 'Jeu des 7 familles', text: 'Rejoins ma partie (code ' + S.room + ')', url }); } catch (e) { /* annulé */ } }
        else if (navigator.clipboard) { await navigator.clipboard.writeText(url); toast('Lien copié.', 'info'); }
        break;
      }
      case 'kick': if (HOST) { E.removePlayer(HOST.s, b.dataset.id); hostCommit(); } break;
      case 'start': if (HOST) { const r = E.start(HOST.s, ALL_IDS, Math.random); if (!r.ok) toast(esc(r.err), 'info'); hostCommit(); } break;
      case 'replay': if (HOST) { closeModal(); E.start(HOST.s, ALL_IDS, Math.random); hostCommit(); } break;
      case 'skip': if (HOST && confirm('Passer le tour de ' + nameOf(S.turn) + ' ?')) { E.skip(HOST.s, HOST.secret); hostCommit(); } break;
      case 'selF': sel.fam = Number(b.dataset.f); sel.card = null; render(); focusAsk(); break;
      case 'selC': sel.card = b.dataset.card; render(); focusAsk(); break;
      case 'back1': sel.fam = null; sel.card = null; render(); focusAsk(); break;
      case 'back2': sel.card = null; render(); focusAsk(); break;
      case 'askTo': {
        const err = E.canAsk(S, pid, b.dataset.id, sel.card);
        if (err) { toast(esc(err), 'info'); return; }
        act({ t: 'ask', target: b.dataset.id, card: sel.card });
        sel = { target: null, fam: null, card: null };
        render();
        break;
      }
      case 'quiz': openQuiz(); break;
      case 'answer':
        document.querySelectorAll('#quiz .opt').forEach(o => { o.disabled = true; });
        b.classList.add('picked');
        act({ t: 'answer', choice: Number(b.dataset.i) });
        closeModal();
        break;
      case 'view': openModal(cardFull(CARD[b.dataset.card]), 'full'); break;
      case 'family': openModal(`<h2>${esc(famLabel(Number(b.dataset.f)))}</h2>` + KIT.cartes.filter(c => c.f === Number(b.dataset.f)).map(c => cardFull(c)).join(''), 'full'); break;
      case 'cards': openLibrary(null); break;
      case 'libF': $overlay.dataset.libf = b.dataset.f; document.querySelectorAll('#libf .chip').forEach(x => x.classList.toggle('on', x === b)); libRefresh(); break;
      case 'menu':
        openModal(`<div class="menu"><h2>Partie ${esc(S.room)}</h2>
          <button class="btn" data-act="showqr">Afficher le QR code</button>
          <button class="btn" data-act="cards">📚 Consulter les cartes</button>
          <button class="btn ghost" data-act="quit">Quitter la partie</button></div>`, 'sheet');
        break;
      case 'showqr': {
        const url = location.origin + location.pathname + '?room=' + S.room;
        let svg = '';
        if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
        openModal(`<div class="center"><div class="code">${esc(S.room)}</div><div class="qr">${svg}</div><p class="small">Un joueur déconnecté peut revenir en scannant ce code.</p></div>`, 'sheet');
        break;
      }
      case 'close':
        closeModal();
        if (S && S.pending && S.pending.asker === pid) render();
        break;
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$overlay.hidden && !document.getElementById('quiz')) closeModal();
    if (e.key === 'Enter' && e.target && e.target.id === 'code') document.querySelector('[data-act="join"]').click();
  });

  /* ───────── démarrage ───────── */
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* hors ligne indisponible */ });
  }
  if (me.room && (!urlRoom || urlRoom === me.room)) enterRoom(me.room, me.host);
  else { if (me.room) { me.room = null; me.host = false; save('7f-me', me); } renderHome(); }

  window.__jeu7f = { get state() { return S; }, get pid() { return pid; } }; // aide au test
})();
