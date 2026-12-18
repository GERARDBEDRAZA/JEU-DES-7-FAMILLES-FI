# Le jeu des 7 familles — version connectée

Chaque joueur joue sur son propre téléphone, dans le même salon. Il faut entre 2 et 6 joueurs.

## Mise en ligne (≈ 10 minutes)

### 1. Créer le salon en ligne (Supabase, gratuit)
1. Créez un compte et un projet sur https://supabase.com. Aucune table n’est nécessaire : le jeu utilise seulement le canal temps réel (« Realtime Broadcast »).
2. Dans **Project Settings → API**, copiez :
   - l’**URL du projet** (`https://xxxx.supabase.co`) ;
   - la **clé publique** (`anon` ou `publishable`). Ne prenez jamais la clé `service_role` / `secret`.
3. Collez ces deux valeurs dans `config.js`.

### 2. Publier sur GitHub Pages
1. Sur GitHub, créez un dépôt public, par exemple `jeu-7-familles`.
2. Bouton **Add file → Upload files** : déposez **tout le contenu** du dossier, y compris les dossiers `img/` et `lib/`. Validez avec **Commit changes**.
3. Allez dans **Settings → Pages**. Dans **Source**, choisissez **Deploy from a branch**, puis la branche `main` et le dossier `/ (root)`. Cliquez sur **Save**.
4. Après environ une minute, le jeu est en ligne à l’adresse `https://<compte>.github.io/jeu-7-familles/`.

## Jouer
1. L’hôte ouvre l’adresse, saisit son prénom et touche **Créer une partie**. Un code à 4 lettres et un QR code s’affichent.
2. Les autres scannent le QR code avec l’appareil photo de leur téléphone, saisissent leur prénom et rejoignent la partie.
3. L’hôte touche **Lancer la partie**.
4. À ton tour, choisis un joueur, puis une famille dont tu as déjà au moins une carte, puis la carte que tu veux demander.
   - S’il l’a, tu dois **dégainer le bon argument** parmi 3 propositions. Si tu as juste, tu gagnes la carte et tu rejoues. Sinon, la carte reste chez lui et le tour passe.
   - S’il ne l’a pas, c’est « Pioche ! ». Si tu tires la carte que tu avais demandée, tu rejoues.
5. Une famille complète se pose automatiquement. Quand les 7 familles sont posées, celui qui en a le plus a gagné.

**Astuce :** sur iPhone, utilisez Safari → Partager → **Sur l’écran d’accueil**. Sur Android, utilisez Chrome → **Installer l’application**.

## Bon à savoir
- **L’hôte fait tourner la partie.** Il doit garder le jeu ouvert. S’il recharge la page, la partie reprend où elle en était.
- **Un joueur déconnecté** revient en rouvrant la page ou en scannant à nouveau le QR code (menu ⋯ → Afficher le QR code). Il retrouve sa main. L’hôte peut aussi passer le tour d’un joueur absent.
- **Sans `config.js` rempli**, le jeu fonctionne en *mode test local* : chaque onglet d’un même navigateur compte pour un joueur. C’est pratique pour essayer le jeu seul.
- **Mettre à jour un argument :** modifiez `cards.js`, puis changez `VERSION` dans `sw.js` pour que les téléphones rechargent la nouvelle version.
- **Pas de triche, mais pas de coffre-fort :** les mains circulent sur le canal de la partie. Un joueur qui ouvre les outils de développement pourrait les lire. Pour un jeu en famille, c’est sans conséquence.

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html` | page et styles |
| `app.js` | écrans, salon, réseau |
| `engine.js` | règles du jeu (exécutées chez l’hôte) |
| `cards.js` | les 42 cartes : famille, personnage, idée reçue, arguments |
| `config.js` | les identifiants du salon Supabase |
| `img/` | les illustrations extraites du kit |
| `lib/` | Supabase JS 2.120 et le générateur de QR code (copies locales) |
| `sw.js`, `manifest.json`, `icon-*.png` | installation sur l’écran d’accueil et fonctionnement hors ligne |
