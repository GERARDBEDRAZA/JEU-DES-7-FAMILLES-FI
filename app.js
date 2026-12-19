/* Jeu des 7 familles connecté — version « punchy » : affichage, salon, réseau, sons. */
(function () {
  'use strict';

  const APP_VERSION = 14;   // à augmenter à chaque mise à jour (comme VERSION dans sw.js)
  const E = window.Engine;
  const KIT = window.KIT;
  const CARD = Object.fromEntries(KIT.cartes.map(c => [c.id, c]));
  const FAM = KIT.familles;
  const $app = document.getElementById('app');
  const $overlay = document.getElementById('overlay');
  const $toasts = document.getElementById('toasts');
  const $flash = document.getElementById('flash');

  /* ───────── utilitaires ───────── */
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const configured = !!(window.CONFIG && window.CONFIG.SUPABASE_URL && window.CONFIG.SUPABASE_ANON_KEY);
  // En mode test local, chaque onglet est un joueur distinct : identité par onglet.
  const store = () => { try { return configured ? window.localStorage : window.sessionStorage; } catch (e) { return null; } };
  const load = (k, d) => { try { const v = store().getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const save = (k, v) => { try { store().setItem(k, JSON.stringify(v)); } catch (e) { /* indisponible */ } };
  const del = k => { try { store().removeItem(k); } catch (e) { /* rien */ } };
  const gget = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const gset = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* rien */ } };
  const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
  const roomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join('');
  const famName = f => FAM[f].nom;
  const famLabel = f => (f <= 2 ? 'famille des ' : 'famille ') + FAM[f].nom;
  const famStyle = f => { const F = FAM[f]; return `--fc:${F.c};--fl:${F.cl};--fd:${F.cd}`; };
  const vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* rien */ } };

  /* ───────── rumble : vibration (Android) + secousse d'écran (tous téléphones) ───────── */
  let rumbleOn = gget('7f-vib') !== '0';
  const RUMBLE = {
    tap:   { v: [12], shake: null },
    tick:  { v: [25], shake: null },
    light: { v: [35], shake: 's' },
    turn:  { v: [50, 40, 50], shake: 's' },
    duel:  { v: [90, 50, 160], shake: 'm' },
    hit:   { v: [220], shake: 'l' },
    win:   { v: [30, 40, 30, 40, 110], shake: 's' },
    steal: { v: [60, 30, 60, 30, 260], shake: 'l' },
    quake: { v: [70, 30, 70, 30, 70, 30, 320], shake: 'xl' }
  };
  let shakeTimer = null;
  function rumble(kind) {
    if (!rumbleOn) return;
    const r = RUMBLE[kind]; if (!r) return;
    vibrate(r.v);
    if (r.shake && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      const el = document.body;
      el.classList.remove('rumble-s', 'rumble-m', 'rumble-l', 'rumble-xl');
      void el.offsetWidth;
      el.classList.add('rumble-' + r.shake);
      clearTimeout(shakeTimer);
      shakeTimer = setTimeout(() => el.classList.remove('rumble-' + r.shake), r.shake === 'xl' ? 900 : 550);
    }
  }
  /* iPhone (iOS 18+) : pas d'API de vibration, mais basculer un interrupteur système
     produit un retour haptique. Ne fonctionne que pendant un appui de l'utilisateur. */
  const hapticSwitch = (() => {
    try {
      const lab = document.createElement('label');
      lab.setAttribute('aria-hidden', 'true');
      lab.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
      const inp = document.createElement('input');
      inp.type = 'checkbox'; inp.setAttribute('switch', ''); inp.tabIndex = -1;
      lab.appendChild(inp); document.body.appendChild(lab);
      return lab;
    } catch (e) { return null; }
  })();
  function tapHaptic() { if (rumbleOn && hapticSwitch && !navigator.vibrate) { try { hapticSwitch.click(); } catch (e) { /* rien */ } } }

  /* ───────── état local ───────── */
  let pid = load('7f-pid', null);
  if (!pid) { pid = rid(10); save('7f-pid', pid); }
  let me = load('7f-me', { name: '', room: null, host: false });
  if (!me.name) me.name = gget('7f-name') || '';
  let S = null, ONLINE = {}, HOST = null, net = null, netMode = null, outbox = null;
  let seenEv = -1, seenGid = null, wasIn = false, joinedAt = 0, lastStateAt = 0;
  let lastSig = null, beats = 0;
  let clockOffset = 0;                         // Date.now() - horloge de l'hôte
  let beatTimer = null, tickTimer = null, wakeLock = null;
  let duel = null;                             // { key, openedAt, answered }
  let muted = gget('7f-mute') === '1';
  const hostNow = () => Date.now() - clockOffset;

  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

  /* ───────── sons (synthèse, aucun fichier) ───────── */
  let actx = null;
  function audio() {
    if (muted) return null;
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      return actx;
    } catch (e) { return null; }
  }
  function tone(notes, type, gain) {
    const a = audio(); if (!a) return;
    let t = a.currentTime;
    notes.forEach(([f, d]) => {
      const o = a.createOscillator(), g = a.createGain();
      o.type = type || 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain || 0.18, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(a.destination); o.start(t); o.stop(t + d + 0.02);
      t += d * 0.85;
    });
  }
  const SFX = {
    turn: () => tone([[660, .09], [990, .14]], 'sine', .2),
    duel: () => tone([[220, .08], [330, .08], [440, .16]], 'square', .08),
    win: () => tone([[523, .08], [659, .08], [784, .08], [1047, .22]], 'triangle', .2),
    lose: () => tone([[300, .12], [200, .28]], 'sawtooth', .08),
    draw: () => tone([[880, .05], [740, .05], [620, .1]], 'sine', .12),
    family: () => tone([[523, .1], [659, .1], [784, .1], [1047, .1], [784, .1], [1047, .35]], 'triangle', .22),
    tick: () => tone([[1200, .03]], 'square', .04),
    click: () => tone([[500, .03]], 'sine', .06),
    trombone: () => tone([[392, .32], [370, .32], [349, .32], [311, .9]], 'sawtooth', .07),
    splat: () => noise(.18, 600, 'lowpass', .5),
    clap: () => { for (let i = 0; i < 6; i++) setTimeout(() => noise(.06, 2500, 'highpass', .35), i * 110 + Math.random() * 40); },
    crowd: () => { noise(2.6, 900, 'bandpass', .22, true); for (let i = 0; i < 14; i++) setTimeout(() => noise(.05, 2800, 'highpass', .18), 300 + i * 140 + Math.random() * 60); },
    elect: () => tone([[196, .12], [196, .12], [262, .18], [330, .18], [392, .45]], 'square', .09)
  };
  function noise(dur, freq, ftype, gain, swell) {
    const a = audio(); if (!a) return;
    const len = Math.floor(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource(); src.buffer = buf;
    const f = a.createBiquadFilter(); f.type = ftype; f.frequency.value = freq;
    const g = a.createGain(), t = a.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + (swell ? dur * .3 : .01));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(a.destination); src.start(t); src.stop(t + dur + .05);
  }

  /* ───────── voix du tribun (synthèse vocale du téléphone, ton de meeting) ───────── */
  let voiceOn = gget('7f-voice') !== '0';
  function frVoice() {
    if (!('speechSynthesis' in window)) return null;
    const vs = speechSynthesis.getVoices().filter(v => /^fr/i.test(v.lang));
    return vs.find(v => /thomas|daniel|henri|paul|nicolas|male|homme/i.test(v.name)) || vs.find(v => /fr-FR/i.test(v.lang)) || vs[0] || null;
  }
  if ('speechSynthesis' in window) { try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices(); } catch (e) { /* rien */ } }
  /* Lecture robuste :
     - on garde une référence aux phrases (sinon certains navigateurs les « oublient » en route) ;
     - on n'appelle cancel() que si une lecture est en cours, puis on attend un instant (bug de Chrome) ;
     - on relance régulièrement la synthèse (Chrome s'interrompt sur les textes longs) ;
     - en cas d'échec, on le dit au lieu de rester muet. */
  let speakQueue = [], keepAlive = null, speakingBtn = null;
  function stopTribun() {
    try { speechSynthesis.cancel(); } catch (e) { /* rien */ }
    speakQueue = []; clearInterval(keepAlive); keepAlive = null;
    if (speakingBtn) { speakingBtn.textContent = speakingBtn.dataset.label || '🎤 Écouter en mode tribun'; speakingBtn = null; }
  }
  function tribun(text, opts) {
    opts = opts || {};
    if (!text) return false;
    if (opts.card) {
      const i = CARD[opts.card] ? CARD[opts.card].args.indexOf(text) : -1;
      const k = opts.card + '|' + i;
      if (i >= 0 && recKeys.has(k)) { if (voiceOn || opts.user) playRecording(k, opts); return true; }
    }
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      if (opts.user) toast('🔇 La lecture vocale n’est pas disponible dans ce navigateur. Ouvre le jeu dans Chrome (Android) ou Safari (iPhone).', 'info', 4500);
      return false;
    }
    if (!voiceOn && !opts.user) return false;
    const v = frVoice();
    if (!v && opts.user && speechSynthesis.getVoices().length && !speechSynthesis.getVoices().some(x => /^fr/i.test(x.lang))) {
      toast('Aucune voix française installée sur ce téléphone : la lecture risque d’être muette ou avec un accent. (Réglages → Synthèse vocale)', 'info', 5000);
    }
    const parts = (text.match(/[^.!?:;]+[.!?:;…]*/g) || [text]).map(t => t.trim()).filter(Boolean);
    const go = () => {
      speakQueue = parts.map((t, i) => {
        const u = new SpeechSynthesisUtterance(t);
        if (v) u.voice = v;
        u.lang = (v && v.lang) || 'fr-FR';
        const last = i === parts.length - 1;
        const excl = /!\s*$/.test(t);
        u.rate = last ? 0.8 : (excl ? 0.95 : 0.9);   // débit posé, qui ralentit sur la chute
        u.pitch = last ? 1.08 : (excl ? 1.0 : 0.82); // voix grave, qui monte sur les exclamations et la chute
        // la clameur démarre juste avant la fin de la dernière phrase
        if (last && opts.crowd !== false) u.onstart = () => setTimeout(() => sfx('crowd'), Math.max(600, t.length * 55));
        u.volume = 1;
        if (last) u.onend = () => { clearInterval(keepAlive); keepAlive = null; if (speakingBtn) { speakingBtn.textContent = speakingBtn.dataset.label; speakingBtn = null; } };
        u.onerror = ev => {
          clearInterval(keepAlive); keepAlive = null;
          if (opts.user && ev && ev.error && ev.error !== 'interrupted' && ev.error !== 'canceled') toast('🔇 Lecture impossible (' + esc(ev.error) + '). Vérifie le volume et le mode silencieux.', 'info', 4500);
          if (speakingBtn) { speakingBtn.textContent = speakingBtn.dataset.label; speakingBtn = null; }
        };
        return u;
      });
      speakQueue.forEach(u => speechSynthesis.speak(u));
      clearInterval(keepAlive);
      keepAlive = setInterval(() => { try { if (speechSynthesis.speaking && !speechSynthesis.paused) { speechSynthesis.pause(); speechSynthesis.resume(); } else if (!speechSynthesis.speaking && !speechSynthesis.pending) { clearInterval(keepAlive); keepAlive = null; } } catch (e) { /* rien */ } }, 9000);
    };
    try {
      if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); setTimeout(go, 120); }
      else go();   // appel direct : il reste rattaché au toucher de l'utilisateur (indispensable sur iPhone)
      if (speechSynthesis.paused) speechSynthesis.resume();
    } catch (e) { if (opts.user) toast('🔇 Lecture impossible sur ce navigateur.', 'info'); return false; }
    return true;
  }
  /* ───────── Ma voix de tribun : enregistrements personnels, gardés sur ce téléphone ───────── */
  const VDB = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      try {
        const r = indexedDB.open('jeu7f-voix', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('rec');
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    }));
    const tx = (mode, fn) => open().then(db => new Promise((res, rej) => { const t = db.transaction('rec', mode); const st = t.objectStore('rec'); const q = fn(st); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }));
    return {
      get: k => tx('readonly', st => st.get(k)),
      put: (k, v) => tx('readwrite', st => st.put(v, k)),
      del: k => tx('readwrite', st => st.delete(k)),
      keys: () => tx('readonly', st => st.getAllKeys())
    };
  })();
  const recKeys = new Set();
  VDB.keys().then(ks => { (ks || []).forEach(k => recKeys.add(k)); }).catch(() => { /* stockage indisponible */ });
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  function voiceTools(cardId, i) {
    if (!canRecord) return '';
    const k = cardId + '|' + i, has = recKeys.has(k);
    return `<span class="vtools" data-k="${k}">
      <button class="vbtn" data-act="rec" data-k="${k}">${has ? '🎙 Refaire' : '🎙 Ma voix'}</button>
      ${has ? `<button class="vbtn" data-act="play" data-k="${k}">▶︎ Écouter</button><button class="vbtn" data-act="delrec" data-k="${k}" aria-label="Supprimer">🗑</button>` : ''}</span>`;
  }
  function refreshVoiceTools(k) {
    document.querySelectorAll(`.vtools[data-k="${k}"]`).forEach(el => {
      const [cid, i] = k.split('|');
      el.outerHTML = voiceTools(cid, Number(i));
    });
  }
  let rec = null; // { k, mr, chunks, stream, t0, timer, btn }
  async function toggleRecord(btn) {
    const k = btn.dataset.k;
    if (rec) { const same = rec.k === k; rec.mr.stop(); if (same) return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { toast('🎙 Micro refusé ou indisponible. Autorise le micro pour ce site dans les réglages du navigateur.', 'info', 4500); return; }
    stopTribun();
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'].find(m => window.MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec = { k, mr, chunks, stream, t0: Date.now(), btn };
    mr.ondataavailable = ev => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    mr.onstop = async () => {
      clearInterval(rec.timer); stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
      const dur = (Date.now() - rec.t0) / 1000;
      rec = null;
      if (dur < 1 || !blob.size) { toast('Enregistrement trop court.', 'info'); refreshVoiceTools(k); return; }
      try { await VDB.put(k, blob); recKeys.add(k); toast('🎙 Ta version est enregistrée sur ce téléphone.', 'good', 2500); sfx('win'); }
      catch (e) { toast('Impossible d’enregistrer (stockage plein ou navigation privée).', 'info', 4000); }
      refreshVoiceTools(k);
    };
    mr.start();
    btn.classList.add('recording');
    const upd = () => { const sec = Math.floor((Date.now() - (rec ? rec.t0 : Date.now())) / 1000); btn.textContent = `⏺ Stop ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; if (sec >= 60 && rec) rec.mr.stop(); };
    upd(); rec.timer = setInterval(upd, 250);
    rumble('tap');
  }
  let recAudio = null;
  async function playRecording(k, opts) {
    opts = opts || {};
    try {
      const blob = await VDB.get(k); if (!blob) return false;
      stopTribun();
      if (recAudio) { recAudio.pause(); URL.revokeObjectURL(recAudio.src); }
      recAudio = new Audio(URL.createObjectURL(blob));
      recAudio.onended = () => { if (opts.crowd !== false) sfx('crowd'); };
      await recAudio.play();
      return true;
    } catch (e) { return false; }
  }

  /* iPhone : la première lecture doit partir d'un toucher. On « déverrouille » la voix au premier appui. */
  let voiceUnlocked = false;
  function unlockVoice() {
    if (voiceUnlocked || !('speechSynthesis' in window)) return;
    voiceUnlocked = true;
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* rien */ }
  }
  const sfx = k => { try { SFX[k](); } catch (e) { /* rien */ } };

  /* ───────── réseau ───────── */
  async function connect(room, onMsg) {
    if (configured && window.supabase) {
      const client = window.supabase.createClient(window.CONFIG.SUPABASE_URL, window.CONFIG.SUPABASE_ANON_KEY, { realtime: { params: { eventsPerSecond: 30 } } });
      const ch = client.channel('jeu7f-' + room, { config: { broadcast: { self: false } } });
      ch.on('broadcast', { event: 'm' }, ({ payload }) => onMsg(payload));
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('délai dépassé')), 12000);
        ch.subscribe(st => {
          if (st === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
          else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') { clearTimeout(t); reject(new Error(st)); }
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

  let probing = false, collided = false;
  function onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (probing) { if (m.t === 'state') collided = true; return; }
    if (m.t === 'fx') { receiveThrow(m); return; }
    if (HOST) { hostHandle(m); return; }
    if (m.t === 'state' && m.s && m.s.room === me.room) {
      if (typeof m.app === 'number' && m.app !== APP_VERSION) versionMismatch(m.app);
      if (typeof m.now === 'number') clockOffset = Date.now() - m.now;
      applyState(m.s, m.online || {});
    } else if (m.t === 'refuse' && m.to === pid) leave(String(m.err || 'Impossible de rejoindre.'));
  }

  /* ───────── côté hôte ───────── */
  function hostHandle(m) {
    const s = HOST.s, now = Date.now();
    if (typeof m.pid !== 'string') return;
    HOST.seen[m.pid] = now;
    switch (m.t) {
      case 'hello': {
        const r = E.addPlayer(s, m.pid, String(m.name || 'Joueur').slice(0, 20));
        if (!r.ok) { net.send({ t: 'refuse', to: m.pid, err: r.err }); return; }
        break;
      }
      case 'ask': E.ask(s, HOST.secret, KIT, m.pid, String(m.target), String(m.card), Math.random, now); break;
      case 'answer': E.answer(s, HOST.secret, m.pid, m.choice, m.ms, now); break;
      case 'quizDone': E.quizDone(s, KIT, m.pid, m.good, m.ms, Math.random, now); break;
      case 'ric': E.launchRic(s, m.pid, now); break;
      case 'vote': E.voteRic(s, m.pid, m.choice, now); break;
      case 'ping': return;
      case 'probe': net.send({ t: 'state', s: HOST.s, online: hostOnline(), now: Date.now() }); return;
      default: return;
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
    if (net) net.send({ t: 'state', s: HOST.s, online, now: Date.now(), app: APP_VERSION });
    applyState(HOST.s, online);
  }

  function act(m) {
    m.pid = pid;
    if (HOST) { hostHandle(m); return; }
    outbox = { m, seq: S ? S.seq : -1, tries: 0 };
    net && net.send(m);
  }

  /* ───────── réception d'état ───────── */
  function applyState(s, online) {
    if (!HOST && S && s.gid === S.gid && s.seq < S.seq) return;
    const inGame = s.players.some(p => p.id === pid);
    if (!HOST && !inGame && s.phase === 'lobby' && !wasIn) return; // ma demande n'est pas encore traitée
    const prev = S;
    const newGame = !prev || s.gid !== seenGid;
    S = s; ONLINE = online || {}; lastStateAt = Date.now();
    if (outbox && s.seq !== outbox.seq) outbox = null;
    if (newGame) { seenGid = s.gid; seenEv = (!prev && s.phase !== 'lobby') ? s.evSeq : 0; }
    if (inGame) wasIn = true;
    if (!inGame && !HOST) { leave(wasIn ? 'L’hôte t’a retiré de la partie.' : 'Cette partie a déjà commencé sans toi.'); return; }
    const fresh = s.events.filter(e => e.seq > seenEv);
    if (fresh.length) seenEv = fresh[fresh.length - 1].seq;
    const sig = s.gid + ':' + s.seq + ':' + JSON.stringify(ONLINE);
    if (sig === lastSig && !fresh.length) return;   // simple battement de cœur : rien à redessiner
    lastSig = sig;
    trackChanges(s, newGame);
    render();
    FX.newCards.clear(); FX.bump.clear(); FX.deal = false; FX.lost = false; FX.wobble = false; FX.crownIn = false;
    syncDuel();
    syncVote();
    fresh.forEach(showEvent);
    keepAwake(s.phase === 'play');
  }

  /* ───────── effets visuels ───────── */
  const FX = { newCards: new Set(), bump: new Set(), deal: false, lost: false, hand: null, scores: null, gid: null, wobble: false, crownIn: false, fav: null };
  function trackChanges(s, newGame) {
    if (s.phase !== 'play') { FX.hand = null; FX.scores = null; return; }
    const hand = (s.hands[pid] || []).slice();
    if (newGame || FX.gid !== s.gid || !FX.hand) { FX.deal = true; }
    else {
      hand.forEach(c => { if (!FX.hand.includes(c)) FX.newCards.add(c); });
      const posedF = s.posed[pid] || [];
      FX.lost = FX.hand.some(c => !hand.includes(c) && !posedF.includes(E.famOf(c)));
      s.players.forEach(p => { if (FX.scores && (s.scores[p.id] || 0) > (FX.scores[p.id] || 0)) FX.bump.add(p.id); });
    }
    if (FX.fav !== s.favori) FX.crownIn = true;
    FX.fav = s.favori;
    FX.gid = s.gid; FX.hand = hand; FX.scores = Object.assign({}, s.scores);
  }

  /* Confettis : petit canvas temporaire, aux couleurs d'une famille ou de toutes. */
  function confetti(colors, opts) {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    opts = opts || {};
    const cv = document.createElement('canvas');
    cv.className = 'confetti';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = innerWidth, H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    document.body.appendChild(cv);
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const n = opts.n || 90, rain = !!opts.rain;
    const parts = Array.from({ length: n }, () => {
      const a = -Math.PI / 2 + (Math.random() - .5) * 1.9, v = 7 + Math.random() * 9;
      return rain
        ? { x: Math.random() * W, y: -20 - Math.random() * H * .6, vx: (Math.random() - .5) * 2, vy: 2 + Math.random() * 3, r: Math.random() * 6.28, vr: (Math.random() - .5) * .3, w: 7 + Math.random() * 6, h: 4 + Math.random() * 4, c: colors[Math.floor(Math.random() * colors.length)] }
        : { x: W / 2, y: H * .55, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * 6.28, vr: (Math.random() - .5) * .4, w: 7 + Math.random() * 6, h: 4 + Math.random() * 4, c: colors[Math.floor(Math.random() * colors.length)] };
    });
    const t0 = performance.now(), dur = opts.dur || 1800;
    (function frame(t) {
      const k = (t - t0) / dur;
      g.clearRect(0, 0, W, H);
      parts.forEach(p => {
        p.vy += rain ? .05 : .32; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        g.save(); g.globalAlpha = Math.max(0, 1 - Math.max(0, k - .7) / .3);
        g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1);
        g.restore();
      });
      if (k < 1) requestAnimationFrame(frame); else cv.remove();
    })(t0);
  }
  const ALLC = FAM.map(F => F.c);

  /* Deux téléphones avec deux versions différentes du jeu ne se comprennent pas :
     on le signale et on propose de recharger. */
  let mismatchShown = false;
  function versionMismatch(hostVer) {
    if (mismatchShown) return;
    mismatchShown = true;
    const mine = APP_VERSION;
    const msg = hostVer > mine
      ? 'Ton téléphone a une ancienne version du jeu. Touche « Mettre à jour » : tu reviendras dans la même partie.'
      : 'Le téléphone de l’hôte a une ancienne version du jeu : il doit fermer et rouvrir la page (sans quitter la partie).';
    const el = document.createElement('div');
    el.className = 'updbar';
    el.innerHTML = `<span>⚠️ ${msg}</span>${hostVer > mine ? '<button class="btn primary small-btn" data-act="reload">Mettre à jour</button>' : ''}`;
    document.body.appendChild(el);
  }

  /* ───────── salon ───────── */
  async function enterRoom(room, asHost) {
    me.room = room; me.host = !!asHost; save('7f-me', me);
    wasIn = false; S = null; seenEv = -1; seenGid = null; lastSig = null; joinedAt = Date.now(); clockOffset = 0;
    history.replaceState(null, '', location.pathname + '?room=' + room);
    renderWaiting('Connexion au salon ' + room + '…');
    try { net = await connect(room, onMessage); }
    catch (e) { renderWaiting('Connexion impossible (' + e.message + '). Vérifiez le réseau puis réessayez.', true); return; }
    if (asHost) {
      const saved = load('7f-host-' + room, null);
      if (!saved) {
        // ce code est-il déjà pris par une autre partie en cours ? (une chance sur des centaines de milliers)
        probing = true; collided = false;
        net.send({ t: 'probe', pid });
        await new Promise(r => setTimeout(r, 1500));
        probing = false;
        if (collided) { try { net.close(); } catch (e) { /* rien */ } net = null; enterRoom(roomCode(), true); return; }
      }
      HOST = (saved && saved.s && saved.s.v === 3 && saved.s.hostId === pid) ? { s: saved.s, secret: saved.secret || {}, seen: {} }
        : { s: E.newGame(room, { id: pid, name: me.name }), secret: {}, seen: {} };
      hostCommit();
      clearInterval(tickTimer);
      tickTimer = setInterval(() => { if (HOST && E.tick(HOST.s, HOST.secret, Math.random, Date.now(), KIT)) hostCommit(); }, 250);
    } else net.send({ t: 'hello', pid, name: me.name });
    clearInterval(beatTimer);
    beatTimer = setInterval(heartbeat, 3000);
  }

  function heartbeat() {
    if (!net) return;
    beats++;
    if (HOST) { if (beats % 4 === 0) net.send({ t: 'state', s: HOST.s, online: hostOnline(), now: Date.now() }); return; }
    if (!S) {
      net.send({ t: 'hello', pid, name: me.name });
      const late = Date.now() - joinedAt > 9000;
      renderWaiting(late ? 'Aucune partie trouvée pour le code ' + me.room + '. L’hôte doit garder le jeu ouvert.' : 'Connexion au salon ' + me.room + '…', late);
      return;
    }
    if (outbox && outbox.tries < 6) { outbox.tries++; net.send(outbox.m); }
    if (beats % 3 === 0) net.send({ t: 'ping', pid });
    if (Date.now() - lastStateAt > 30000) net.send({ t: 'hello', pid, name: me.name });
  }

  function leave(msg) {
    clearInterval(beatTimer); clearInterval(tickTimer);
    if (net) { try { net.close(); } catch (e) { /* rien */ } }
    net = null; HOST = null; S = null; outbox = null; duel = null;
    me.room = null; me.host = false; save('7f-me', me);
    history.replaceState(null, '', location.pathname);
    closeModal(); keepAwake(false);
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

  /* ───────── briques d'affichage ───────── */
  const nameOf = id => { const p = S && S.players.find(x => x.id === id); return p ? p.name : '?'; };
  const nm = id => id === pid ? 'Tu' : esc(nameOf(id));
  const nmObj = id => id === pid ? 'toi' : esc(nameOf(id));
  const verb = (id, tu, il) => id === pid ? tu : il;

  function cardFull(c, good) {
    return `<article class="card" style="${famStyle(c.f)}">
      <header class="card-h"><span class="card-name">${esc(c.nom)}</span><span class="card-num">${c.n}</span><span class="card-fam">${esc(famLabel(c.f))}</span></header>
      <p class="card-idee">${esc(c.idee)}</p>
      <img class="card-img" src="img/${c.id}.webp" alt="" loading="lazy">
      <ul class="card-args">${c.args.map((a, i) => `<li class="${good === a ? 'good' : ''}">${esc(a)}${voiceTools(c.id, i)}</li>`).join('')}</ul>
      <button class="btn small-btn tribun-btn" data-act="say" data-t="${esc(c.args.join(' '))}">🎤 Écouter en mode tribun</button>
      <p class="small vhint">🎙 Enregistre ta version d’un argument : c’est ta voix qu’on entendra quand tu gagnes un duel avec lui.</p>
    </article>`;
  }

  let dealIdx = 0;
  function miniCard(id) {
    const c = CARD[id];
    const cls = FX.newCards.has(id) ? 'new' : FX.deal ? 'deal' : '';
    const st = FX.deal ? `;animation-delay:${(dealIdx++) * 70}ms` : '';
    return `<button class="mini ${cls}" style="${famStyle(c.f)}${st}" data-act="view" data-card="${c.id}">
      <img src="img/${c.id}.webp" alt="" loading="lazy"><span class="mini-n">${c.n}</span><span class="mini-name">${esc(c.nom)}</span></button>`;
  }

  function timerBar(deadline, total, cls) {
    if (!deadline) return '';
    return `<div class="tbar ${cls || ''}"><i data-deadline="${deadline}" data-total="${total}"></i></div>`;
  }

  function openModal(html, cls) {
    $overlay.innerHTML = `<div class="modal ${cls || ''}" role="dialog" aria-modal="true">${cls && cls.includes('duel') ? '' : '<button class="close" data-act="close" aria-label="Fermer">✕</button>'}${html}</div>`;
    $overlay.hidden = false;
  }
  function closeModal() { $overlay.hidden = true; $overlay.innerHTML = ''; }

  function toast(html, cls, ms) {
    const el = document.createElement('div');
    el.className = 'toast ' + (cls || '');
    el.innerHTML = html;
    el.addEventListener('click', () => el.remove());
    $toasts.appendChild(el);
    while ($toasts.children.length > 2) $toasts.firstChild.remove();
    setTimeout(() => el.classList.add('out'), ms || 3200);
    setTimeout(() => el.remove(), (ms || 3200) + 400);
  }

  /* Flash plein écran, non bloquant, en file d'attente */
  const flashQ = [];
  let flashing = false;
  function flash(big, sub, cls, ms) {
    flashQ.push({ big, sub, cls, ms: ms || 1500 });
    if (flashQ.length > 3) flashQ.splice(0, flashQ.length - 3);
    if (!flashing) nextFlash();
  }
  function nextFlash() {
    const f = flashQ.shift();
    if (!f) { flashing = false; $flash.hidden = true; return; }
    flashing = true;
    $flash.className = 'flash ' + (f.cls || '');
    $flash.innerHTML = `<div class="flash-in"><div class="flash-big">${f.big}</div>${f.sub ? `<div class="flash-sub">${f.sub}</div>` : ''}</div>`;
    $flash.hidden = false;
    void $flash.offsetWidth; $flash.classList.add('on');
    setTimeout(nextFlash, f.ms);
  }

  /* ───────── événements ───────── */
  function showEvent(e) {
    const c = e.card ? CARD[e.card] : null;
    const cn = c ? `<b>${esc(c.nom)}</b>` : '';
    const involved = e.actor === pid || e.target === pid;
    switch (e.type) {
      case 'start':
        flash('C’est parti !', 'En jeu : ' + e.fams.map(f => esc(famName(f))).join(' · '), 'go', 2000); sfx('win'); break;
      case 'turn':
        if (e.actor === pid) { flash('À toi !', '', 'me', 900); sfx('turn'); rumble('turn'); }
        break;
      case 'duel':
        sfx('duel');
        if (e.target === pid || e.actor === pid) rumble('duel');
        if (!involved) toast(`⚔️ <b>Duel !</b> ${esc(nameOf(e.actor))} réclame ${cn} à ${esc(nameOf(e.target))}`, 'info', 2600);
        break;
      case 'draw':
        if (e.actor === pid) { flash('Pioche !', `${esc(nameOf(e.target))} n’a pas ${cn}`, 'draw', 1300); sfx('draw'); rumble('light'); }
        else toast(`🂠 ${nmObj(e.target) === 'toi' ? 'Tu n’avais pas' : esc(nameOf(e.target)) + ' n’a pas'} ${cn} : ${esc(nameOf(e.actor))} pioche.`, 'info', 2200);
        break;
      case 'goodDraw':
        flash('🍀 Bonne pioche !', `${nm(e.actor)} ${verb(e.actor, 'tires', 'tire')} ${cn} et ${verb(e.actor, 'rejoues', 'rejoue')}`, 'good', 1500); sfx('win'); if (e.actor === pid) rumble('win'); break;
      case 'crown':
        flash(`<i class="sash" role="img" aria-label="écharpe tricolore"></i> ${nm(e.to)} ${verb(e.to, 'reçois', 'reçoit')} l’écharpe !`, (e.reason === 'quiz' ? 'Vainqueur de l’échauffement' : 'Tenant·e du titre') + ` · +${e.bonus} pts · à abattre !`, e.to === pid ? 'family' : 'neutral', 2200);
        sfx('elect'); if (e.to === pid) rumble('win');
        break;
      case 'alternance':
        urne();
        flash('🗳 ALTERNANCE !', e.from ? `${nm(e.to)} ${verb(e.to, 'passes', 'passe')} devant ${nmObj(e.from)} dans les intentions de vote et ${verb(e.to, 'reçois', 'reçoit')} l’écharpe` : `${nm(e.to)} ${verb(e.to, 'prends', 'prend')} la tête des intentions de vote et ${verb(e.to, 'reçois', 'reçoit')} l’écharpe`, e.to === pid ? 'family' : e.from === pid ? 'bad' : 'go', 2200);
        if (e.to === pid) { sfx('elect'); rumble('quake'); confetti(['#ffd400', '#ffe27a', '#ffffff'], { n: 120 }); }
        else if (e.from === pid) { sfx('trombone'); rumble('hit'); }
        else sfx('crowd');
        break;
      case 'ric':
        flash('🗳 RÉFÉRENDUM !', `${nm(e.actor)} ${verb(e.actor, 'lances', 'lance')} un RIC révocatoire contre ${nmObj(e.target)} <i class="sash" role="img" aria-label="écharpe tricolore"></i>`, e.target === pid ? 'bad' : 'go', 1800);
        sfx('duel'); rumble(e.target === pid ? 'hit' : 'duel');
        break;
      case 'revoked':
        flash('🚫 RÉVOQUÉ !', `${nm(e.target)} ${verb(e.target, 'es', 'est')} suspendu·e ${e.n} tour${e.n > 1 ? 's' : ''} · ${e.yes}/${e.total} pour`, e.target === pid ? 'bad' : 'good', 2200);
        if (e.target === pid) { sfx('trombone'); rumble('steal'); }
        else { sfx('crowd'); rumble('win'); confetti(['#e5397a', '#ffffff', '#16121f'], { n: 80 }); }
        break;
      case 'ricFail':
        flash(e.target === pid ? '😎 Le peuple t’a gardé !' : '😏 Le favori survit !', `Référendum rejeté · ${e.yes}/${e.total} pour`, e.target === pid ? 'good' : 'bad', 2000);
        if (e.target === pid) sfx('win'); else { sfx('trombone'); }
        break;
      case 'suspSkip':
        toast(`🚫 ${e.actor === pid ? 'Tu es suspendu·e : ton tour passe' : esc(nameOf(e.actor)) + ' est suspendu·e : tour passé'}${e.left ? ` (encore ${e.left})` : ''}.`, e.actor === pid ? 'me' : 'info');
        break;
      case 'reinstated':
        toast(`↩️ ${e.actor === pid ? 'Ta suspension est terminée' : esc(nameOf(e.actor)) + ' fait son retour'} !`, 'info');
        break;
      case 'duelWon':
        flash(`⚡ ${nm(e.actor)} ${verb(e.actor, 'dégaines', 'dégaine')} !`, `${cn} ${e.actor === pid ? 'est à toi' : 'passe chez ' + esc(nameOf(e.actor))} · +${e.pts}${e.combo ? ' 🔥 COMBO' : ''}`, e.actor === pid ? 'good' : e.target === pid ? 'bad' : 'neutral', 1600);
        sfx(e.actor === pid ? 'win' : e.target === pid ? 'lose' : 'draw');
        if (e.actor === pid) { confetti([FAM[CARD[e.card].f].c, '#ffe27a', '#ffffff'], { n: e.combo ? 90 : 50 }); rumble('win'); setTimeout(() => tribun(e.good, { card: e.card }), 900); }
        else if (e.target === pid) rumble('hit');
        favReact(e.fav, e.actor, e.target, e.anti);
        break;
      case 'duelDef': {
        const keep = e.target === pid ? `Tu gardes ${cn}` : `${esc(nameOf(e.target))} garde ${cn}`;
        const sn = e.stolen ? `${esc(CARD[e.stolen].nom)} (${esc(famName(CARD[e.stolen].f))})` : '';
        const steal = !e.stolen ? '' : e.actor === pid ? ` et te vole ${sn}` : e.target === pid ? ` et tu voles ${sn} à ${esc(nameOf(e.actor))}` : ` et vole ${sn} à ${esc(nameOf(e.actor))}`;
        flash(`🛡 ${nm(e.target)} ${verb(e.target, 'défends', 'défend')} !`, `${keep}${steal} · +${e.pts}${e.combo ? ' 🔥' : ''}`, e.target === pid ? 'good' : e.actor === pid ? 'bad' : 'neutral', 1900);
        sfx(e.target === pid ? 'win' : e.actor === pid ? 'lose' : 'draw');
        if (e.target === pid) { confetti(['#7cc4ff', '#ffffff', FAM[CARD[e.card].f].c], { n: 50 }); rumble('win'); setTimeout(() => tribun(e.good, { card: e.card }), 900); }
        else if (e.actor === pid) rumble(e.stolen ? 'steal' : 'hit');
        favReact(e.fav, e.target, e.actor, e.anti);
        break;
      }
      case 'duelNone':
        flash('😶 Personne !', `${cn} reste chez ${nmObj(e.target)}`, 'neutral', 1400); sfx('lose'); break;
      case 'posed':
        flash('🏆 FAMILLE !', `${nm(e.actor)} ${verb(e.actor, 'poses', 'pose')} la ${esc(famLabel(e.fam))} · +${e.pts}`, e.actor === pid ? 'family' : 'neutral', 2000);
        sfx('family'); rumble(e.actor === pid ? 'quake' : 'light');
        confetti([FAM[e.fam].c, FAM[e.fam].cl, '#ffffff', '#16121f'], { n: e.actor === pid ? 140 : 70 });
        break;
      case 'timeout': toast(`⏱ Temps écoulé : ${e.actor === pid ? 'ton tour passe' : 'tour de ' + esc(nameOf(e.actor)) + ' passé'}.`, e.actor === pid ? 'me' : 'info'); break;
      case 'refill': if (e.actor === pid) toast('Main vide : tu pioches une carte.', 'info'); break;
      case 'nodeck': toast('La pioche est vide : le tour passe.', 'info'); break;
      case 'skip': toast(`⏭ L’hôte a passé le tour de ${esc(nameOf(e.actor))}.`, 'info'); break;
      case 'end':
        sfx('family'); rumble((e.winners || []).includes(pid) ? 'quake' : 'light');
        confetti(ALLC.concat(['#ffffff']), { rain: true, n: (e.winners || []).includes(pid) ? 220 : 90, dur: 3500 });
        break;
    }
  }

  function favReact(fav, winner, loser, anti) {
    if (!fav) return;
    if (winner === fav) setTimeout(() => annoy(fav), 1700);
    else if (loser === fav) {
      FX.wobble = true;
      setTimeout(() => { const c = document.querySelector('.pl.fav .crown'); if (c) { c.classList.remove('wobble'); void c.offsetWidth; c.classList.add('wobble'); } }, 50);
      toast(fav === pid ? '📉 Tu chutes dans les sondages !' : `📉 Le favori chute dans les sondages !${anti ? ' (+1 bonus anti-favori)' : ''}`, fav === pid ? 'me' : 'good', 2600);
    }
  }

  /* ───────── duel (sur les deux téléphones concernés) ───────── */
  function syncDuel() {
    const p = S && S.phase === 'play' ? S.pending : null;
    const mine = p && (p.asker === pid || p.target === pid);
    if (!mine) {
      if (duel) { duel = null; if (document.getElementById('duel')) closeModal(); }
      return;
    }
    const key = p.asker + '|' + p.card + '|' + p.start;
    if (!duel || duel.key !== key || !document.getElementById('duel')) {
      const fresh = !duel || duel.key !== key;
      duel = fresh ? { key, openedAt: performance.now(), answered: false } : duel;
      openDuel(p);
    }
    updateDuel(p);
  }

  function openDuel(p) {
    const c = CARD[p.card];
    const amAsker = p.asker === pid;
    const other = amAsker ? p.target : p.asker;
    openModal(`<div id="duel" class="duelbox" style="${famStyle(c.f)}">
      <div class="duel-h"><span class="duel-tag">⚔️ DUEL</span><span class="duel-vs">${amAsker ? 'toi' : esc(nameOf(other))} <i>vs</i> ${amAsker ? esc(nameOf(other)) : 'toi'}</span></div>
      ${timerBar(p.deadline, E.DUEL_MS, 'duel-t')}
      <p class="duel-role">${amAsker ? `Tu réclames <b>${esc(c.nom)}</b> à ${esc(nameOf(other))} : dégaine le bon argument avant ${esc(nameOf(other))} !` : `${esc(nameOf(other))} te réclame <b>${esc(c.nom)}</b> : défends-la ! Trouve le bon argument avant lui ou elle pour la garder.`}</p>
      <div class="duel-card"><img src="img/${c.id}.webp" alt=""><div><b>${esc(c.nom)}</b><span>${esc(c.idee)}</span></div></div>
      <p class="duel-q">Quel argument lui répondre ?</p>
      <div class="duel-opts ${amAsker ? '' : 'locked'}" id="dopts">${p.options.map((o, i) => `<button class="opt" data-act="answer" data-i="${i}" ${amAsker ? '' : 'disabled'}>${esc(o)}</button>`).join('')}
        ${amAsker ? '' : `<div class="lockmsg" id="lockmsg">La défense se prépare… <b id="lockn">2</b></div>`}</div>
      <p class="duel-status" id="dstatus"></p>
    </div>`, 'duel');
    if (!amAsker) {
      const unlockAt = duel.openedAt + E.DEF_DELAY;
      const iv = setInterval(() => {
        const left = Math.ceil((unlockAt - performance.now()) / 1000);
        const box = document.getElementById('dopts');
        if (!box) { clearInterval(iv); return; }
        const n = document.getElementById('lockn'); if (n) n.textContent = Math.max(left, 0);
        if (left <= 0) {
          clearInterval(iv);
          box.classList.remove('locked');
          const lm = document.getElementById('lockmsg'); if (lm) lm.remove();
          if (!duel || !duel.answered) box.querySelectorAll('.opt').forEach(b => { b.disabled = false; });
          sfx('tick');
        }
      }, 100);
    }
  }

  function updateDuel(p) {
    const st = document.getElementById('dstatus'); if (!st) return;
    const other = p.asker === pid ? p.target : p.asker;
    const os = p.status[other], ms = p.status[pid];
    let t = '';
    if (ms === 'ko' && !duel.shook) { duel.shook = true; const box = document.getElementById('duel'); if (box) box.classList.add('shake'); rumble('hit'); }
    if (ms === 'ko') t = '❌ Mauvais argument… ' + (os ? '' : 'en attente de ' + esc(nameOf(other)) + '.');
    else if (ms === 'ok') t = '✅ Bonne réponse envoyée ! Verdict…';
    if (os === 'ko') t += ` <span class="o">${esc(nameOf(other))} s’est trompé·e !</span>`;
    else if (os === 'ok') t += ` <span class="o">${esc(nameOf(other))} a répondu…</span>`;
    st.innerHTML = t;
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
      ${configured ? '' : `<p class="alert warn"><b>Mode test local.</b> Salon en ligne non configuré (<code>config.js</code>) : les joueurs doivent être des onglets du même navigateur.</p>`}
      <label class="field">Ton prénom<input id="name" maxlength="20" autocomplete="nickname" value="${esc(me.name)}" placeholder="ex. Camille"></label>
      ${urlRoom ? `<button class="btn primary big" data-act="join">Rejoindre la partie <b>${esc(urlRoom)}</b></button>
        <button class="btn" data-act="create">Créer une autre partie</button>` :
        `<button class="btn primary big" data-act="create">Créer une partie</button>
        <div class="join-row"><input id="code" maxlength="4" placeholder="CODE" autocapitalize="characters" autocomplete="off"><button class="btn" data-act="join">Rejoindre</button></div>`}
      <div class="join-row"><button class="btn" data-act="solo">🎯 Réviser seul (quiz)</button><button class="btn" data-act="shareQuiz" aria-label="Partager le lien du quiz">📤</button></div>
      <a class="btn tournee-link" href="tournee.html">🚐 Tournée de campagne <small>· nouveau jeu de course</small></a>
      <button class="btn ghost" data-act="cards">📚 Consulter les 42 cartes</button>
      <details class="rules"><summary>Règles express</summary>
        <ol>
          <li>L’hôte crée la partie et choisit le format : Express (3 familles), Standard (5) ou Complète (7). Les autres scannent le QR code.</li>
          <li>À ton tour (20 s), touche la carte que tu veux dans une famille que tu as déjà commencée.</li>
          <li>Si l’autre l’a : <b>DUEL</b> sur vos deux téléphones, 10 s. Le premier qui dégaine le bon argument gagne. Celui qui défend démarre 2 s après.</li>
          <li>Tu gagnes : la carte est à toi, tu rejoues. Il défend : il la garde, et si tu t’es trompé il te vole une carte.</li>
          <li>Il ne l’a pas : pioche. Bonne pioche = tu rejoues. 👁 indique les cartes dont tout le monde a vu le propriétaire.</li>
          <li>Points : bon argument +1 (+2 en série 🔥), famille posée +3. Le plus haut score gagne.</li>
          <li><i class="sash" role="img" aria-label="écharpe tricolore"></i> L’<b>écharpe tricolore</b> distingue le favori (vainqueur de l’échauffement ou de la partie précédente) part avec +2. Le battre en duel rapporte +1. Le dépasser au score, c’est l’<b>alternance</b> : l’écharpe passe à celui qui prend la tête des intentions de vote.</li>
          <li>🗳 Chaque joueur a un <b>RIC révocatoire</b> par partie : si la majorité vote oui, le favori est suspendu 1 à 3 tours (durée votée) et ne peut plus défendre ses cartes.</li>
          <li>Pendant un duel, les autres peuvent lancer des 🍅 ou des 👏 sur les duellistes.</li>
        </ol></details>
    </section>`;
  }

  function palmares() {
    const P = S.palmares || {};
    const list = S.players.filter(p => P[p.id]).sort((a, b) => P[b.id] - P[a.id]);
    if (!list.length) return '';
    return `<div class="palm"><b>🏛 Palmarès du salon</b>${list.map(p => `<span>${esc(p.name)} ${'<i class="sash" role="img" aria-label="écharpe tricolore"></i>'.repeat(Math.min(P[p.id], 5))}${P[p.id] > 5 ? '×' + P[p.id] : ''}${S.lastWinner === p.id ? ' <small>(président·e sortant·e)</small>' : ''}</span>`).join('')}</div>`;
  }

  function renderLobby() {
    const url = location.origin + location.pathname + '?room=' + S.room;
    const isHost = !!HOST;
    const st = S.settings;
    $app.innerHTML = `<section class="screen lobby">
      <h1>Salle d’attente</h1>
      <div class="code">${esc(S.room)}</div>
      <div class="qr" id="qr"></div>
      <p class="small">Scanne avec l’appareil photo${netMode === 'local' ? ' — <b>mode test : ouvre le lien dans un autre onglet</b>' : ''}.</p>
      <button class="btn" data-act="share">Partager le lien</button>
      <h2>Format</h2>
      <div class="modes">${Object.entries(E.MODES).map(([k, m]) => `<button class="mode ${st.mode === k ? 'on' : ''}" data-act="mode" data-m="${k}" ${isHost ? '' : 'disabled'}><b>${m.label}</b><span>${m.fams} familles · ${m.duree}</span></button>`).join('')}</div>
      <div class="chrono"><span>⏱ Chrono 20 s par tour</span>
        <button class="sw ${st.chrono ? 'on' : ''}" data-act="chrono" ${isHost ? '' : 'disabled'} aria-pressed="${st.chrono}"><i></i></button></div>
      <h2>Joueurs (${S.players.length}/6)</h2>
      <ul class="plist">${S.players.map(p => `<li><span>${esc(p.name)}${p.id === pid ? ' (toi)' : ''}${p.id === S.hostId ? ' <small class="hosttag">hôte</small>' : ''}</span>
        ${isHost && p.id !== pid ? `<button class="x" data-act="kick" data-id="${esc(p.id)}" aria-label="Retirer">✕</button>` : ''}</li>`).join('')}</ul>
      ${palmares()}
      ${isHost ? `<button class="btn primary big" data-act="warmup" ${S.players.length < 2 ? 'disabled' : ''}>🎯 Lancer avec échauffement</button>
        <button class="btn" data-act="start" ${S.players.length < 2 ? 'disabled' : ''}>Lancer directement</button>
        <p class="small">L’échauffement : 5 questions pour désigner qui porte l’écharpe tricolore <i class="sash" role="img" aria-label="écharpe tricolore"></i>.</p>${S.players.length < 2 ? '<p class="small">Il faut au moins 2 joueurs.</p>' : ''}`
        : '<p class="wait">L’hôte va lancer la partie…</p>'}
      <button class="btn ghost" data-act="quit">Quitter</button>
    </section>`;
    const box = document.getElementById('qr');
    if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); box.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
    else box.innerHTML = `<p class="small">${esc(url)}</p>`;
    box.dataset.url = url;
  }

  const PCOL = ['#e5397a', '#2f8fd8', '#f2a400', '#2f9e5b', '#8a5bd6', '#e0642c'];
  const pcol = id => PCOL[Math.max(0, S.players.findIndex(p => p.id === id)) % PCOL.length];
  function pollBar() {
    const tot = S.players.reduce((a, p) => a + Math.max(0, S.scores[p.id] || 0), 0);
    if (!tot) return '';
    return `<div class="poll" aria-label="Intentions de vote"><span class="poll-l">📊 Intentions de vote</span><div class="poll-b">${S.players.map(p => {
      const v = Math.max(0, S.scores[p.id] || 0), pc = Math.round(100 * v / tot);
      return v ? `<i style="width:${(100 * v / tot).toFixed(1)}%;background:${pcol(p.id)}" title="${esc(p.name)}">${pc >= 14 ? esc(p.name.slice(0, 8)) + ' ' + pc + '%' : ''}</i>` : '';
    }).join('')}</div></div>`;
  }
  /* ── Échauffement : quiz commun avant la partie ── */
  let WQ = null; // { gid, i, good, t0, done, lock }
  function renderWarmup() {
    const W = S.warmup;
    if (!WQ || WQ.gid !== S.gid) WQ = { gid: S.gid, i: 0, good: 0, t0: performance.now(), done: !!W.results[pid], lock: false };
    if (WQ.done || W.results[pid]) { WQ.done = true; renderWarmupWait(); return; }
    if (document.getElementById('wq') && Number(document.getElementById('wq').dataset.i) === WQ.i) { updateWarmupStatus(); return; }
    const q = W.questions[WQ.i];
    $app.innerHTML = `<section class="screen warm">
      <div class="warm-h"><span class="duel-tag">🎯 ÉCHAUFFEMENT</span><span>${WQ.i + 1}/${W.questions.length}</span></div>
      ${timerBar(W.deadline, E.WARMUP_MS, 'duel-t')}
      <p class="small">Le meilleur reçoit <b>l’écharpe tricolore <i class="sash" role="img" aria-label="écharpe tricolore"></i></b> (+${E.FAV_BONUS} pts)… et la cible de tous.</p>
      ${quizCard(q, WQ.i)}
      <p class="small" id="wstatus"></p>
    </section>`;
    updateWarmupStatus();
    tickBars();
  }
  function quizCard(q, i) {
    const c = CARD[q.card];
    return `<div class="qcard" id="wq" data-i="${i}" style="${famStyle(c.f)}">
      <p class="qsub">${esc(q.sub)}</p>
      <h2 class="qq">${esc(q.q)}</h2>
      ${q.type !== 'fact' ? `<img class="qimg" src="img/${c.id}.webp" alt="">` : ''}
      <div class="qopts">${q.options.map((o, k) => `<button class="opt" data-act="qans" data-k="${k}">${esc(o)}</button>`).join('')}</div>
    </div>`;
  }
  function updateWarmupStatus() {
    const el = document.getElementById('wstatus'); if (!el) return;
    const done = S.players.filter(p => S.warmup.results[p.id]).length;
    el.textContent = `${done}/${S.players.length} joueurs ont terminé`;
  }
  function renderWarmupWait() {
    const W = S.warmup;
    $app.innerHTML = `<section class="screen warm center">
      <div class="warm-h"><span class="duel-tag">🎯 ÉCHAUFFEMENT</span></div>
      ${timerBar(W.deadline, E.WARMUP_MS, 'duel-t')}
      <h2>Tu as ${W.results[pid] ? W.results[pid].good : WQ.good}/${W.questions.length} bonnes réponses</h2>
      <p class="wait">En attente des autres candidats…</p>
      <ul class="plist">${S.players.map(p => `<li><span>${esc(p.name)}${p.id === pid ? ' (toi)' : ''}</span><span>${W.results[p.id] ? '✅ ' + W.results[p.id].good + '/' + W.questions.length : '⏳'}</span></li>`).join('')}</ul>
    </section>`;
    tickBars();
  }
  function warmupAnswer(btn) {
    if (!WQ || WQ.lock || WQ.done) return;
    const q = S.warmup.questions[WQ.i];
    const k = Number(btn.dataset.k);
    WQ.lock = true;
    const ok = k === q.correct;
    if (ok) WQ.good++;
    document.querySelectorAll('#wq .opt').forEach((b, j) => { b.disabled = true; if (j === q.correct) b.classList.add('right'); else if (j === k) b.classList.add('wrong'); });
    sfx(ok ? 'win' : 'lose'); rumble(ok ? 'light' : 'hit');
    setTimeout(() => {
      WQ.lock = false; WQ.i++;
      if (!S || S.phase !== 'warmup') return;
      if (WQ.i >= S.warmup.questions.length) {
        WQ.done = true;
        act({ t: 'quizDone', good: WQ.good, ms: Math.round(performance.now() - WQ.t0) });
        if (S && S.phase === 'warmup') renderWarmupWait();
      } else renderWarmup();
    }, ok ? 650 : 1100);
  }

  /* ── Réviser seul (depuis l'accueil) ── */
  let SOLO = null;
  function openSolo() {
    if (!window.Quiz) { toast('⚠️ Le fichier quiz.js est absent du site : il faut le déposer sur GitHub.', 'info', 5000); return; }
    SOLO = { qs: window.Quiz.make(KIT, 10), i: 0, good: 0, lock: false };
    soloRender();
  }
  function soloRender() {
    if (SOLO.i >= SOLO.qs.length) {
      const g = SOLO.good, n = SOLO.qs.length;
      openModal(`<div class="center solo-end"><div class="duel-tag">🎯 RÉVISION</div><h2>${g}/${n}</h2>
        <p>${g >= 9 ? 'Tribun·e confirmé·e ! 🎤' : g >= 6 ? 'Bon niveau de meeting 👏' : 'Encore un tour de révision ? 📚'}</p>
        <button class="btn primary big" data-act="solo">Rejouer</button>
        <button class="btn" data-act="shareQuiz">📤 Partager le quiz</button>
        <button class="btn ghost" data-act="close">Fermer</button></div>`, 'full');
      if (g >= 6) confetti(ALLC, { n: 90 });
      return;
    }
    const q = SOLO.qs[SOLO.i];
    openModal(`<div class="solo"><div class="warm-h"><span class="duel-tag">🎯 RÉVISION</span><span>${SOLO.i + 1}/${SOLO.qs.length} · ${SOLO.good} ✅</span></div>
      ${quizCard(q, SOLO.i).replace(/data-act="qans"/g, 'data-act="sans"')}<div id="scorr"></div></div>`, 'full');
  }
  function soloAnswer(btn) {
    if (!SOLO || SOLO.lock) return;
    const q = SOLO.qs[SOLO.i], k = Number(btn.dataset.k), ok = k === q.correct;
    SOLO.lock = true; if (ok) SOLO.good++;
    document.querySelectorAll('#wq .opt').forEach((b, j) => { b.disabled = true; if (j === q.correct) b.classList.add('right'); else if (j === k) b.classList.add('wrong'); });
    sfx(ok ? 'win' : 'lose'); rumble(ok ? 'light' : 'hit');
    const c = CARD[q.card];
    document.getElementById('scorr').innerHTML = `<div class="corr ${ok ? 'ok' : 'ko'}"><b>${ok ? '✅ Bien vu !' : '❌ Raté.'}</b>
      ${q.full ? `<p>${esc(c.nom)} ${esc(c.idee)} → <i>${esc(q.full)}</i></p><button class="btn ghost small-btn" data-act="say" data-t="${esc(q.full)}">🎤 Écouter en tribun</button>` : `<p>Carte : ${esc(c.nom)} ${esc(c.idee)}</p>`}
      <button class="btn primary big" data-act="snext">Question suivante</button></div>`;
    const sc = document.getElementById('scorr'); if (sc) sc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function scoreboard() {
    return `<div class="players">${S.players.map(p => {
      const on = ONLINE[p.id] !== false, st = (S.streak || {})[p.id] || 0;
      const fav = S.favori === p.id, susp = (S.suspended || {})[p.id] || 0;
      return `<div class="pl ${S.turn === p.id ? 'turn' : ''} ${on ? '' : 'off'} ${p.id === pid ? 'me' : ''} ${fav ? 'fav' : ''} ${susp ? 'susp' : ''}" style="--pc:${pcol(p.id)}">
        ${fav ? `<span class="crown ${FX.wobble ? 'wobble' : ''} ${FX.crownIn ? 'drop' : ''}"><i class="sash big"></i></span>` : ''}
        ${susp ? `<span class="suspbadge">🚫 ${susp}</span>` : ''}
        <span class="pl-name">${esc(p.name)}${p.id === S.hostId ? ' <small class="hosttag">hôte</small>' : ''}${st >= 2 ? ' 🔥' : ''}</span>
        <span class="pl-score ${FX.bump.has(p.id) ? 'bump' : ''}">${S.scores[p.id] || 0}<small> pts</small></span>
        <span class="pl-stats">🂠 ${(S.hands[p.id] || []).length} · ${(S.posed[p.id] || []).map(f => `<i class="d" style="${famStyle(f)}"></i>`).join('') || '—'}</span></div>`;
    }).join('')}</div>`;
  }

  function actionPanel() {
    const p = S.pending;
    if (p) {
      const c = CARD[p.card];
      const st = id => p.status[id] === 'ok' ? '✅' : p.status[id] === 'ko' ? '❌' : '…';
      return `<div class="panel duelwatch">${timerBar(p.deadline, E.DUEL_MS)}
        <p>⚔️ <b>${esc(nameOf(p.asker))}</b> ${st(p.asker)} <i>vs</i> <b>${esc(nameOf(p.target))}</b> ${st(p.target)} pour <b>${esc(c.nom)}</b></p>
        <p class="small">« ${esc(c.idee)} »</p>
        ${p.asker !== pid && p.target !== pid ? `<div class="throws"><button class="throw" data-act="throw" data-k="tomato">🍅 Tomate</button><button class="throw" data-act="throw" data-k="clap">👏 Bravo</button></div>` : ''}</div>`;
    }
    if (S.vote) {
      const v = S.vote, nv = Object.keys(v.ballots).length, ne = S.players.length - 1;
      return `<div class="panel votewatch">${timerBar(v.deadline, E.RIC_MS)}
        <p>🗳 <b>Référendum révocatoire</b> contre <b>${esc(nameOf(v.target))}</b> <i class="sash" role="img" aria-label="écharpe tricolore"></i></p>
        <p class="small">${v.target === pid ? '😰 Le peuple vote ta révocation…' : (v.ballots[pid] != null ? 'A voté !' : '')} ${nv}/${ne} bulletins</p></div>`;
    }
    if (S.turn !== pid) {
      const off = ONLINE[S.turn] === false;
      return `<div class="panel">${timerBar(S.turnDeadline, E.TURN_MS)}<p>Au tour de <b>${esc(nameOf(S.turn))}</b>${off ? ' (déconnecté·e)' : ''}…</p>
        ${HOST ? `<button class="btn ghost small-btn" data-act="skip">Passer son tour</button>` : ''}</div>`;
    }
    if (outbox && !HOST) return `<div class="panel me"><p><b>Demande envoyée…</b></p></div>`;
    const hand = S.hands[pid] || [];
    const fams = S.fams.filter(f => hand.some(c => E.famOf(c) === f));
    return `<div class="panel me ask" id="askpanel">
      ${timerBar(S.turnDeadline, E.TURN_MS, 'me')}
      <h2>À toi ! <small>Touche la carte que tu veux</small></h2>
      ${fams.map(f => {
        const missing = KIT.cartes.filter(c => c.f === f && !hand.includes(c.id));
        const k = 6 - missing.length;
        return `<div class="askfam" style="${famStyle(f)}"><div class="askfam-h"><span>${esc(famName(f))}</span><span>${k}/6</span></div>
          <div class="asktiles">${missing.map(c => {
            const holder = S.known[c.id];
            const seen = holder && holder !== pid && (S.hands[holder] || []).includes(c.id);
            return `<button class="atile ${seen ? 'seen' : ''}" data-act="pick" data-card="${c.id}">
              <img src="img/${c.id}.webp" alt=""><b>${esc(c.nom)}</b><small>${esc(c.idee)}</small>
              ${seen ? `<em>👁 ${esc(nameOf(holder))}</em>` : ''}</button>`;
          }).join('')}</div></div>`;
      }).join('')}
    </div>`;
  }

  function ricBar() {
    if (!S.favori || S.pending || S.vote) return '';
    const err = E.canRic(S, pid);
    if (err) return '';
    return `<button class="ricbtn" data-act="ricAsk">🗳 RIC révocatoire contre ${esc(nameOf(S.favori))} <i class="sash" role="img" aria-label="écharpe tricolore"></i> <small>(1 par partie)</small></button>`;
  }

  /* ── vote du référendum (fenêtre sur les téléphones des électeurs) ── */
  let voteKey = null;
  function syncVote() {
    const v = S && S.phase === 'play' ? S.vote : null;
    const mustVote = v && v.target !== pid && v.ballots[pid] == null && voteKey !== 'voted:' + v.deadline;
    if (!mustVote) { if (document.getElementById('votebox')) closeModal(); return; }
    const key = v.initiator + v.deadline;
    if (voteKey === key && document.getElementById('votebox')) return;
    voteKey = key;
    openModal(`<div id="votebox" class="votebox">
      <div class="duel-h"><span class="duel-tag">🗳 RIC</span><span class="duel-vs">${esc(nameOf(v.initiator))} propose</span></div>
      ${timerBar(v.deadline, E.RIC_MS, 'duel-t')}
      <h2>Révoquer ${esc(nameOf(v.target))} <i class="sash" role="img" aria-label="écharpe tricolore"></i> ?</h2>
      <p class="small">S’il est révoqué, le favori passe ses tours et ne peut plus défendre ses cartes. La majorité des votants décide ; la durée retenue est la médiane des « oui ».</p>
      <button class="btn big" data-act="vote" data-c="0">✋ Non, il reste</button>
      <div class="voteyes">${[1, 2, 3].map(n => `<button class="btn primary big" data-act="vote" data-c="${n}">Oui · ${n} tour${n > 1 ? 's' : ''}</button>`).join('')}</div>
    </div>`, 'duel');
  }

  /* ── tomates et applaudissements ── */
  let lastThrow = 0;
  function sendThrow(k) {
    const now = Date.now();
    if (now - lastThrow < 700 || !S || !S.pending) return;
    lastThrow = now;
    const m = { t: 'fx', k, from: pid, name: me.name, to: [S.pending.asker, S.pending.target] };
    net && net.send(m);
    toast(k === 'tomato' ? '🍅 Tomate lancée !' : '👏 Applaudissements envoyés !', 'info', 1200);
  }
  function receiveThrow(m) {
    if (!m || !Array.isArray(m.to) || !m.to.includes(pid) || (m.k !== 'tomato' && m.k !== 'clap')) return;
    const who = String(m.name || '').slice(0, 20);
    if (m.k === 'tomato') {
      const el = document.createElement('div');
      el.className = 'splat';
      const x = 15 + Math.random() * 70, y = 20 + Math.random() * 55;
      el.style.left = x + '%'; el.style.top = y + '%';
      el.innerHTML = `<span class="tom">🍅</span><span class="blot"></span><small>${esc(who)}</small>`;
      document.body.appendChild(el);
      setTimeout(() => { sfx('splat'); rumble('light'); }, 380);
      setTimeout(() => el.remove(), 3200);
    } else {
      for (let i = 0; i < 6; i++) {
        const el = document.createElement('div');
        el.className = 'clapfx'; el.textContent = '👏';
        el.style.left = (10 + Math.random() * 80) + '%'; el.style.animationDelay = (i * 90) + 'ms';
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 2200);
      }
      const tag = document.createElement('div'); tag.className = 'claptag'; tag.textContent = '👏 ' + who;
      document.body.appendChild(tag); setTimeout(() => tag.remove(), 2000);
      sfx('clap');
    }
  }

  /* ── dépouillement : bulletins qui tombent dans l'urne (alternance) ── */
  function urne() {
    const el = document.createElement('div');
    el.className = 'urne';
    el.innerHTML = '<span class="ballot b1">✉️</span><span class="ballot b2">✉️</span><span class="ballot b3">✉️</span><span class="box">🗳️</span><span class="crownup"><i class="sash big"></i></span>';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2400);
  }

  /* ── animation « Encore lui ! » quand le favori tient ── */
  const ANNOY = ['Encore lui ! 🙄', 'Inarrêtable… 😏', 'Sondage : 87 % d’opinions favorables', 'Il ne lâche rien 😤', 'Le favori se moque de vous 😎', 'Personne pour l’arrêter ?'];
  function annoy(favId) {
    if (favId === pid) { flash('😎 Inarrêtable !', 'Tu gardes l’écharpe', 'family', 1300); sfx('win'); return; }
    const el = document.createElement('div');
    el.className = 'annoy';
    el.innerHTML = `<span class="smug">😏</span><b>${esc(ANNOY[Math.floor(Math.random() * ANNOY.length)])}</b><small>${esc(nameOf(favId))} <i class="sash" role="img" aria-label="écharpe tricolore"></i></small>`;
    document.body.appendChild(el);
    sfx('trombone');
    setTimeout(() => el.remove(), 2600);
  }

  function lastArgument() {
    const e = [...S.events].reverse().find(x => x.type === 'duelWon' || x.type === 'duelDef' || x.type === 'duelNone');
    if (!e) return '';
    const c = CARD[e.card];
    return `<button class="lastarg" style="${famStyle(c.f)}" data-act="view" data-card="${c.id}" data-good="${esc(e.good)}">
      <span class="la-h">💬 Dernier argument dégainé · ${esc(c.nom)} ${esc(c.idee)}</span>
      <span class="la-t">${esc(e.good)}</span></button>`;
  }

  function handView() {
    dealIdx = 0;
    const hand = (S.hands[pid] || []).slice().sort();
    if (!hand.length) return `<p class="small">Ta main est vide.</p>`;
    const by = {};
    hand.forEach(id => { const f = E.famOf(id); (by[f] = by[f] || []).push(id); });
    return Object.keys(by).map(Number).sort((a, b) => a - b).map(f => `<div class="famrow" style="${famStyle(f)}">
      <div class="famrow-h"><span>${esc(famName(f))}</span><span>${by[f].length}/6</span></div>
      <div class="minis">${by[f].map(miniCard).join('')}</div></div>`).join('');
  }

  function renderGame() {
    const scrollY = window.scrollY;
    $app.innerHTML = `<section class="screen game">
      <div class="topbar"><span class="room">${esc(S.room)}</span><span class="deck">Pioche ${S.deck.length}</span>
        <button class="icon" data-act="mute" aria-label="Son">${muted ? '🔇' : '🔊'}</button>
        <button class="icon" data-act="cards" aria-label="Toutes les cartes">📚</button>
        <button class="icon" data-act="menu" aria-label="Menu">⋯</button></div>
      ${scoreboard()}
      ${pollBar()}
      ${actionPanel()}
      ${ricBar()}
      ${lastArgument()}
      <h2 class="sec">Ma main <small>touche une carte pour lire ses arguments</small></h2>
      <div class="hand ${FX.lost ? 'lost' : ''}">${handView()}</div>
    </section>`;
    if (S.turn === pid && !S.pending) window.scrollTo(0, 0); else window.scrollTo(0, scrollY);
    tickBars();
  }

  function renderEnd() {
    const rank = S.players.map(p => ({ p, sc: S.scores[p.id] || 0, f: (S.posed[p.id] || []).length })).sort((a, b) => b.sc - a.sc || b.f - a.f);
    const w = S.winner || [];
    $app.innerHTML = `<section class="screen end">
      <h1>${w.includes(pid) ? '🎉 Victoire !' : 'Partie terminée'}</h1>
      <p>${w.length > 1 ? 'Égalité : ' + w.map(id => esc(nameOf(id))).join(' et ') : 'Bravo <b>' + esc(nameOf(w[0])) + '</b> !'}</p>
      <ol class="podium">${rank.map((r, i) => `<li class="r${i}"><span class="pos">${['🥇', '🥈', '🥉'][i] || i + 1}</span><b>${esc(r.p.name)}</b>
        <span class="sc">${r.sc} pts</span><span class="dots">${(S.posed[r.p.id] || []).map(f => `<i class="d" style="${famStyle(f)}"></i>`).join('')}</span></li>`).join('')}</ol>
      ${HOST ? `<div class="modes">${Object.entries(E.MODES).map(([k, m]) => `<button class="mode ${S.settings.mode === k ? 'on' : ''}" data-act="mode" data-m="${k}"><b>${m.label}</b><span>${m.fams} familles</span></button>`).join('')}</div>
        <button class="btn primary big" data-act="warmup">🎯 Revanche avec échauffement</button>
        <button class="btn" data-act="replay">Revanche directe (le vainqueur garde l’écharpe <i class="sash" role="img" aria-label="écharpe tricolore"></i>)</button>` : '<p class="wait">L’hôte peut lancer la revanche.</p>'}
      ${palmares()}
      <button class="btn ghost" data-act="cards">📚 Revoir les cartes</button>
      <button class="btn ghost" data-act="quit">Quitter</button>
    </section>`;
    $toasts.innerHTML = '';
    keepAwake(false);
  }

  function render() {
    if (!me.room) { renderHome(); return; }
    if (!S) return;
    if (S.phase === 'lobby') renderLobby();
    else if (S.phase === 'warmup') renderWarmup();
    else if (S.phase === 'play') renderGame();
    else if (S.phase === 'end') { if (document.getElementById('duel')) closeModal(); renderEnd(); }
    else renderWaiting('Ton téléphone a une version du jeu plus ancienne que celle de l’hôte. Ferme et rouvre la page pour continuer.', false);
  }

  /* barres de temps (mises à jour sans tout redessiner) */
  let lastTickSec = null;
  function tickBars() {
    const now = hostNow();
    document.querySelectorAll('[data-deadline]').forEach(el => {
      const d = Number(el.dataset.deadline), tot = Number(el.dataset.total);
      const left = Math.max(0, d - now);
      el.style.width = (100 * left / tot).toFixed(1) + '%';
      el.parentNode.classList.toggle('hurry', left < 4000);
    });
    // tic-tac sur les 3 dernières secondes de MON tour ou de MON duel
    if (S && S.phase === 'play') {
      const d = S.pending && (S.pending.asker === pid || S.pending.target === pid) && !(S.pending.status || {})[pid] ? S.pending.deadline
        : (!S.pending && S.turn === pid ? S.turnDeadline : null);
      if (d) {
        const sec = Math.ceil((d - now) / 1000);
        if (sec <= 3 && sec > 0 && sec !== lastTickSec) { lastTickSec = sec; sfx('tick'); rumble('tick'); }
      }
    }
  }
  setInterval(tickBars, 100);

  /* ───────── bibliothèque de cartes ───────── */
  const norm = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const INDEX = KIT.cartes.map(c => ({ c, t: norm([c.nom, c.idee, famName(c.f), ...c.args].join(' ')) }));
  function openLibrary() {
    openModal(`<div class="lib"><h2>Les 42 cartes</h2>
      <input id="q" type="search" placeholder="Rechercher : retraite, SMIC, nucléaire…" autocomplete="off">
      <div class="chips" id="libf"><button class="chip on" data-act="libF" data-f="">Toutes</button>${FAM.map((F, i) =>
        `<button class="chip fam" style="${famStyle(i)}" data-act="libF" data-f="${i}">${esc(F.nom)}</button>`).join('')}</div>
      <div id="libres"></div></div>`, 'full');
    $overlay.dataset.libf = '';
    document.getElementById('q').addEventListener('input', libRefresh);
    libRefresh();
  }
  function libRefresh() {
    const q = norm((document.getElementById('q') || {}).value || '').trim();
    const f = $overlay.dataset.libf === '' ? null : Number($overlay.dataset.libf);
    const words = q.split(/\s+/).filter(Boolean);
    const res = INDEX.filter(x => (f == null || x.c.f === f) && words.every(w => x.t.includes(w)));
    const box = document.getElementById('libres'); if (!box) return;
    box.innerHTML = res.length ? res.map(x => `<button class="want" style="${famStyle(x.c.f)}" data-act="view" data-card="${x.c.id}">
      <img src="img/${x.c.id}.webp" alt=""><span><b>${esc(x.c.nom)}</b> <small>· ${esc(famName(x.c.f))}</small><br><small>${esc(x.c.idee)}</small></span></button>`).join('')
      : '<p class="small">Aucune carte ne correspond.</p>';
  }

  /* ───────── interactions ───────── */
  function pickCard(card) {
    const others = S.players.filter(o => o.id !== pid && (S.hands[o.id] || []).length);
    if (!others.length) return;
    const holder = S.known[card];
    if (others.length === 1) { sendAsk(others[0].id, card); return; }
    const c = CARD[card];
    const sorted = others.slice().sort((a, b) => (b.id === holder) - (a.id === holder));
    openModal(`<div class="who"><p class="label">${esc(famName(c.f))}</p><h2>À qui demandes-tu ${esc(c.nom.toLowerCase())} ?</h2>
      ${sorted.map(o => `<button class="btn primary big whobtn" data-act="askTo" data-id="${esc(o.id)}" data-card="${c.id}">${esc(o.name)}${o.id === holder ? ' 👁' : ''}<small>${S.hands[o.id].length} cartes</small></button>`).join('')}</div>`, 'sheet');
  }

  function sendAsk(target, card) {
    const err = E.canAsk(S, pid, target, card);
    if (err) { toast(esc(err), 'info'); return; }
    sfx('click');
    closeModal();
    act({ t: 'ask', target, card });
    if (!HOST) render();
  }

  document.addEventListener('pointerdown', () => { if (!muted) audio(); unlockVoice(); }, { once: true });

  document.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-act]');
    if (!b) { if (ev.target === $overlay && !document.getElementById('duel') && !document.getElementById('votebox')) closeModal(); return; }
    const a = b.dataset.act;
    if (a === 'pick' || a === 'askTo' || a === 'answer') { tapHaptic(); if (navigator.vibrate) rumble('tap'); }
    const nameInput = document.getElementById('name');
    const readName = () => {
      const n = (nameInput ? nameInput.value : me.name).trim().slice(0, 20);
      if (!n) { if (nameInput) { nameInput.focus(); nameInput.classList.add('err'); } return null; }
      me.name = n; save('7f-me', me); gset('7f-name', n); return n;
    };
    switch (a) {
      case 'create': if (readName()) enterRoom(roomCode(), true); break;
      case 'join': {
        if (!readName()) return;
        const ci = document.getElementById('code');
        const code = (urlRoom || (ci ? ci.value : '')).toUpperCase().replace(/[^A-Z]/g, '');
        if (code.length !== 4) { if (ci) { ci.classList.add('err'); ci.focus(); } return; }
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
        const url = location.origin + location.pathname + '?room=' + S.room;
        if (navigator.share) { try { await navigator.share({ title: 'Jeu des 7 familles', text: 'Rejoins ma partie (code ' + S.room + ')', url }); } catch (e) { /* annulé */ } }
        else if (navigator.clipboard) { await navigator.clipboard.writeText(url); toast('Lien copié.', 'info'); }
        break;
      }
      case 'mode': if (HOST) { E.setSettings(HOST.s, { mode: b.dataset.m }); hostCommit(); } break;
      case 'chrono': if (HOST) { E.setSettings(HOST.s, { chrono: !HOST.s.settings.chrono }); hostCommit(); } break;
      case 'kick': if (HOST) { E.removePlayer(HOST.s, b.dataset.id); hostCommit(); } break;
      case 'warmup': if (!window.Quiz) { toast('⚠️ Le fichier quiz.js est absent du site : il faut le déposer sur GitHub.', 'info', 5000); break; }
        if (HOST) { closeModal(); const r = E.startWarmup(HOST.s, window.Quiz.make(KIT, 5), Date.now()); if (!r.ok) toast(esc(r.err), 'info'); hostCommit(); } break;
      case 'qans': warmupAnswer(b); break;
      case 'solo': openSolo(); break;
      case 'rec': toggleRecord(b); break;
      case 'play': playRecording(b.dataset.k, { crowd: true }); break;
      case 'delrec':
        if (confirm('Supprimer ton enregistrement de cet argument ?')) { VDB.del(b.dataset.k).then(() => { recKeys.delete(b.dataset.k); refreshVoiceTools(b.dataset.k); }); }
        break;
      case 'reload': {
        try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.update())); } catch (e) { /* rien */ }
        location.reload();
        break;
      }
      case 'shareQuiz': {
        const url = location.origin + location.pathname + '?quiz';
        if (navigator.share) { try { await navigator.share({ title: 'Quiz de révision — 7 familles', text: 'Teste tes arguments en 10 questions', url }); } catch (e) { /* annulé */ } }
        else if (navigator.clipboard) { await navigator.clipboard.writeText(url); toast('Lien du quiz copié.', 'info'); }
        break;
      }
      case 'sans': soloAnswer(b); break;
      case 'snext': SOLO.i++; SOLO.lock = false; soloRender(); break;
      case 'say': {
        if (speakingBtn === b) { stopTribun(); break; }
        stopTribun();
        b.dataset.label = b.dataset.label || b.textContent;
        if (tribun(b.dataset.t, { crowd: true, user: true })) { speakingBtn = b; b.textContent = '⏹ Arrêter la lecture'; }
        break;
      }
      case 'throw': sendThrow(b.dataset.k); break;
      case 'ricAsk': {
        const err = E.canRic(S, pid); if (err) { toast(esc(err), 'info'); break; }
        openModal(`<div class="center"><div class="duel-tag">🗳 RIC</div><h2>Révoquer ${esc(nameOf(S.favori))} <i class="sash" role="img" aria-label="écharpe tricolore"></i> ?</h2>
          <p>Tous les autres joueurs votent pendant 15 s. Si la majorité dit oui, le favori est suspendu 1 à 3 tours (la durée est votée) et ne peut plus défendre ses cartes.</p>
          <p class="small">Un seul RIC par joueur et par partie.</p>
          <button class="btn primary big" data-act="ricGo">🗳 Lancer le référendum</button></div>`, 'sheet');
        break;
      }
      case 'ricGo': closeModal(); act({ t: 'ric' }); break;
      case 'vote': closeModal(); if (S && S.vote) voteKey = 'voted:' + S.vote.deadline; act({ t: 'vote', choice: Number(b.dataset.c) }); toast('🗳 A voté !', 'info', 1500); break;
      case 'voice':
        voiceOn = !voiceOn; gset('7f-voice', voiceOn ? '1' : '0');
        b.textContent = '🎤 Voix du tribun : ' + (voiceOn ? 'oui' : 'non');
        if (voiceOn) tribun('Mes chers amis, le jeu des sept familles est ouvert !', { crowd: true, user: true }); else stopTribun();
        break;
      case 'start': if (HOST) { const r = E.start(HOST.s, KIT, Math.random, Date.now()); if (!r.ok) toast(esc(r.err), 'info'); hostCommit(); } break;
      case 'replay': if (HOST) { E.start(HOST.s, KIT, Math.random, Date.now()); hostCommit(); } break;
      case 'skip': if (HOST && confirm('Passer le tour de ' + nameOf(S.turn) + ' ?')) { E.skip(HOST.s, HOST.secret, Date.now()); hostCommit(); } break;
      case 'pick': pickCard(b.dataset.card); break;
      case 'askTo': sendAsk(b.dataset.id, b.dataset.card); break;
      case 'answer': {
        if (!duel || duel.answered) return;
        duel.answered = true;
        const ms = Math.round(performance.now() - duel.openedAt);
        document.querySelectorAll('#duel .opt').forEach(o => { o.disabled = true; });
        b.classList.add('picked');
        sfx('click');
        act({ t: 'answer', choice: Number(b.dataset.i), ms });
        const st = document.getElementById('dstatus'); if (st) st.textContent = 'Réponse envoyée… verdict !';
        break;
      }
      case 'mute':
        muted = !muted; gset('7f-mute', muted ? '1' : '0');
        b.textContent = muted ? '🔇' : '🔊';
        if (!muted) sfx('click');
        break;
      case 'view': openModal(cardFull(CARD[b.dataset.card], b.dataset.good), 'full flipin'); break;
      case 'cards': openLibrary(); break;
      case 'libF': $overlay.dataset.libf = b.dataset.f; document.querySelectorAll('#libf .chip').forEach(x => x.classList.toggle('on', x === b)); libRefresh(); break;
      case 'menu':
        openModal(`<div class="menu"><h2>Partie ${esc(S.room)}</h2>
          <button class="btn" data-act="voice">🎤 Voix du tribun : ${voiceOn ? 'oui' : 'non'}</button>
          <button class="btn" data-act="vib">📳 Vibrations et secousses : ${rumbleOn ? 'oui' : 'non'}</button>
          <button class="btn" data-act="showqr">Afficher le QR code</button>
          <button class="btn" data-act="cards">📚 Consulter les cartes</button>
          <button class="btn ghost" data-act="quit">Quitter la partie</button></div>`, 'sheet');
        break;
      case 'showqr': {
        const url = location.origin + location.pathname + '?room=' + S.room;
        let svg = '';
        if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
        openModal(`<div class="center"><div class="code">${esc(S.room)}</div><div class="qr">${svg}</div><p class="small">Un joueur déconnecté revient en scannant ce code.</p></div>`, 'sheet');
        break;
      }
      case 'vib':
        rumbleOn = !rumbleOn; gset('7f-vib', rumbleOn ? '1' : '0');
        b.textContent = '📳 Vibrations et secousses : ' + (rumbleOn ? 'oui' : 'non');
        if (rumbleOn) { tapHaptic(); rumble('light'); }
        break;
      case 'close':
        stopTribun();
        if (rec) rec.mr.stop();
        if (recAudio) recAudio.pause();
        closeModal();
        if (!me.room && (params.has('quiz') || location.hash === '#quiz')) history.replaceState(null, '', location.pathname);
        break;
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$overlay.hidden && !document.getElementById('duel')) closeModal();
    if (e.key === 'Enter' && e.target && e.target.id === 'code') { const j = document.querySelector('[data-act="join"]'); if (j) j.click(); }
  });

  /* ───────── démarrage ───────── */
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { /* rien */ });
  const wantQuiz = params.has('quiz') || location.hash === '#quiz';
  if (wantQuiz) { renderHome(); openSolo(); }
  else if (me.room && (!urlRoom || urlRoom === me.room)) enterRoom(me.room, me.host);
  else { if (me.room) { me.room = null; me.host = false; save('7f-me', me); } renderHome(); }

  window.__jeu7f = { get state() { return S; }, get pid() { return pid; } }; // aide au test
})();
