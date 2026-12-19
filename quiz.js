/* Générateur de questions de révision à partir du kit.
   Trois types : idée reçue → argument, argument → idée reçue, chiffres cités par le kit. */
(function (root) {
  'use strict';

  /* Chiffres tels qu'ils figurent dans le kit (« selon le kit »). */
  const FACTS = [
    { q: 'Selon le kit, 5 milliardaires français détiennent autant que combien de Français ?', a: '27 millions', o: ['2 millions', '27 millions', '50 millions'], card: '2-3' },
    { q: 'Selon le kit, combien de mesures compte L’Avenir en commun ?', a: '1 069', o: ['250', '1 069', '3 000'], card: '3-3' },
    { q: 'Selon le kit, sur 100 € versés à une mutuelle, combien financent tes soins ?', a: '78 €', o: ['45 €', '78 €', '96 €'], card: '7-6' },
    { q: 'Selon le kit, combien de chômeur·ses pour un emploi disponible ?', a: '16', o: ['2', '16', '40'], card: '4-2' },
    { q: 'Selon le kit, quelle part des médias est détenue par des milliardaires ?', a: '90 %', o: ['30 %', '60 %', '90 %'], card: '3-4' },
    { q: 'Selon le kit, combien ont coûté les 49 nationalisations sous Mitterrand ?', a: '40 milliards sur 15 ans', o: ['4 milliards sur 2 ans', '40 milliards sur 15 ans', '400 milliards sur 5 ans'], card: '4-3' },
    { q: 'Selon le kit, jusqu’à quel montant par enfant n’y aurait-il pas d’impôt sur l’héritage ?', a: '150 000 €', o: ['15 000 €', '150 000 €', '1 500 000 €'], card: '6-6' },
    { q: 'Selon le kit, de 8 député·es d’extrême droite en 2017, on est passé à combien ?', a: '138', o: ['38', '89', '138'], card: '3-2' },
    { q: 'Selon le kit, en quelle année le programme vise-t-il le 100 % renouvelable ?', a: '2060', o: ['2030', '2045', '2060'], card: '6-1' },
    { q: 'Selon le kit, avant quelle année une femme ne pouvait-elle pas ouvrir un compte bancaire sans l’accord de son mari ?', a: '1965', o: ['1945', '1965', '1981'], card: '6-4' },
    { q: 'Selon le kit, quelle part de la valeur ajoutée des entreprises allait aux salaires dans les années 70 ?', a: '75 %', o: ['50 %', '65 %', '75 %'], card: '6-4' },
    { q: 'Selon le kit, quel est le SMIC brut français cité ?', a: '1 900 €', o: ['1 500 €', '1 900 €', '2 430 €'], card: '4-5' },
    { q: 'Selon le kit, la première année au pouvoir chiffrée prévoit combien de recettes ?', a: '106 milliards', o: ['16 milliards', '106 milliards', '600 milliards'], card: '3-3' },
    { q: 'Selon le kit, quelle part des gens profiterait de la « retraite à 60 ans » promise par Le Pen ?', a: '1,5 %', o: ['1,5 %', '25 %', '60 %'], card: '5-4' }
  ];

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  /* Première phrase d'un argument. */
  function punch(text) {
    const re = /[.!?…](?=\s)/g; let m;
    while ((m = re.exec(text))) if (m.index >= 35) { const t = text.slice(0, m.index + 1); return t.length > 170 ? t.slice(0, 165).replace(/\s+\S*$/, '') + '…' : t; }
    return text.length > 170 ? text.slice(0, 165).replace(/\s+\S*$/, '') + '…' : text;
  }

  /* Renvoie n questions { type, q, sub, options[], correct, card, full } */
  function make(kit, n, rng) {
    rng = rng || Math.random;
    const cards = kit.cartes;
    const pick = arr => arr[Math.floor(rng() * arr.length)];
    const nFacts = Math.max(1, Math.round(n / 5));
    const facts = shuffle(FACTS, rng).slice(0, nFacts);
    const deck = shuffle(cards, rng);
    const out = [];
    let k = 0;
    for (let i = 0; i < n - nFacts; i++) {
      const c = deck[k++ % deck.length];
      const others = shuffle(cards.filter(x => x.f !== c.f), rng).slice(0, 2);
      const gi = Math.floor(rng() * c.args.length);
      if (i % 2 === 0) {
        const opts = shuffle([{ t: punch(c.args[gi]), ok: 1 }, ...others.map(x => ({ t: punch(pick(x.args)) }))], rng);
        out.push({ type: 'arg', q: `${c.nom} ${c.idee}`, sub: 'Quel argument lui répondre ?', options: opts.map(o => o.t), correct: opts.findIndex(o => o.ok), card: c.id, full: c.args[gi] });
      } else {
        const opts = shuffle([{ t: c.idee, ok: 1 }, ...others.map(x => ({ t: x.idee }))], rng);
        out.push({ type: 'idee', q: `« ${punch(c.args[gi])} »`, sub: 'À qui répond cet argument ? Quelqu’un qui…', options: opts.map(o => o.t), correct: opts.findIndex(o => o.ok), card: c.id, full: c.args[gi] });
      }
    }
    facts.forEach(f => {
      const opts = shuffle(f.o, rng);
      out.push({ type: 'fact', q: f.q, sub: 'Les chiffres du kit', options: opts, correct: opts.indexOf(f.a), card: f.card, full: null });
    });
    return shuffle(out, rng);
  }

  const Quiz = { make, punch, FACTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = Quiz;
  else root.Quiz = Quiz;
})(typeof window !== 'undefined' ? window : globalThis);
