# TizenTube — notre fork (notes de travail)

Fork de `reisxd/TizenTube` (importé au commit upstream `f99945a`, GPL-3.0), adapté à nos 2 TV Samsung.
**On installe toujours NOTRE build depuis ce dépôt, jamais une release téléchargée.**
Ce fichier sert à ne pas tout redécouvrir : lis-le avant de fouiller le code.

## Les TV

| | Chambre | Salon |
|---|---|---|
| IP sdb | `192.168.1.130:26101` | `192.168.1.20:26101` (était .13 avant le 26/11/2026 : l’IP change, rescanner si besoin) |
| Modèle | UE55TU7025KXXC | QE75QN85AATXXC (2021) |
| Tizen | 5.5 | 6.0 (armv7) |
| Node du service | v16.5.0 (en-têtes limités à 16 Ko) | **v12.4.0, en-têtes HTTP limités à 8 Ko** |
| DUID | ? (dans le cert Chambre) | `H3CEPZPTYL65K` |
| Profil de signature | `Chambre` (distributeur Public) | `Salon` (distributeur **Partner**) |

- PC hôte : `192.168.1.29` → c'est l'IP à mettre dans *Developer mode* (Apps → 1 2 3 4 5) sur chaque TV, puis redémarrage long de la TV.
- Trouver une TV en mode dev : scanner le port 26101 du /24 (le Salon a répondu en .13 puis en .20).
- Si `sdb connect` dit `failed` ou `offline` : IP hôte pas réglée/TV pas redémarrée, ou relancer `sdb kill-server`.
- `tizen install` → `download failed[116]` (refus en ~50 ms) = **stockage de la TV plein**, pas un problème de signature. Vu sur la Chambre le 26/11/2026 : libérer de la place (Paramètres → Assistance → Entretien de l'appareil → Gérer le stockage, ~70 Mo suffisent), redémarrer la TV, réinstaller. Si on désinstalle TizenTube pour faire de la place, le compte YouTube et les réglages TizenTube de cette TV sont perdus.

## Outils (Windows)

- sdb : `C:\tizen-studio\tools\sdb.exe` · CLI : `C:\tizen-studio\tools\ide\bin\tizen.bat`
- Certificate Manager seul (pas besoin de Tizen Studio) : `C:\tizen-studio\tools\certificate-manager\certificate-manager.exe`
- Profils : `C:\tizen-studio-data\profile\profiles.xml` · certificats : `C:\Users\ismai\SamsungCertificate\<Profil>\`
- Les 2 profils partagent le **même certificat auteur** (`SamsungCertificate\Chambre\author.p12`) ; seul le distributeur change (il contient le DUID de la TV).
- Vérifier un distributeur : `SamsungCertificate\<Profil>\device-profile.xml` (`GrantedPrivilege`, `TestDevice`).

## Build + installation

```bash
node tools/build.mjs --install                                      # Chambre (défaut)
PROFILE=Salon TV=192.168.1.20:26101 node tools/build.mjs --install  # Salon
```

`tools/build.mjs` : rollup de `mods/` → `dist/userScript.js`, embarqué comme chaîne dans
`standalone/service/utils/userScriptContent.js` (généré, gitignoré) ; rollup de `service/` ; babel+ncc
de `standalone/service` ; config.xml sans les flags Cobalt (variante « Old ») ; signature ; `tizen install` + `tizen run`.
App id : `xvvl3S1TT1.TizenTubeStandalone`, service : `xvvl3S1TT1.StandaloneService`.

## Architecture en 30 s

- `standalone/index.html` : page de lancement de l'app ; lance le service (`launchAppControl`), attend qu'il réponde, puis va sur `http://localhost:8100/tv`.
- `standalone/service/index.js` : serveur express (Node du TV, `127.0.0.1:8100`) = proxy vers `www.youtube.com` + `/cors-bypass/<url>` ; injecte `/tizentube/userScript.js` dans `/tv`.
  Routes à nous : `/tizentube/getState` (renvoie aussi `node` et `maxHeaderSize`), `/tizentube/userScript.js`, `/tizentube/thumb/:id`,
  `/tizentube/stats` (compteurs du proxy : requêtes actives, erreurs/timeouts amont, abandons, 30 dernières erreurs).
- `mods/` : l'userscript (adblock, réglages, etc.). Le gros hook est `JSON.parse` dans `mods/features/adblock.js`.

## Déboguer depuis le PC (le service n'écoute qu'en localhost)

```bash
sdb -s 192.168.1.20:26101 forward tcp:18100 tcp:8100
curl http://127.0.0.1:18100/tizentube/getState     # le service tourne ? quelle version de Node ?
curl http://127.0.0.1:18100/tv                     # en cas d'erreur 502/504, le message donne la vraie cause
curl http://127.0.0.1:18100/tizentube/stats        # après un blocage du lecteur : erreurs/timeouts vidéo récents
tizen.bat run -p xvvl3S1TT1.StandaloneService -s <TV>   # lancer le service à la main
```

`sdb shell 0 debug ...` et `sdb dlog` bloquent sur ces TV : ne pas les utiliser.
Simuler la limite de la TV du salon en local : `node --max-http-header-size=8192 script.js`.

## Corrections faites (et pourquoi)

1. **Lecture connectée cassée sur Tizen 5.5** (commit 407d5ae) : Chromium 69 n'a pas `Request.prototype.body`, donc les POST `/youtubei/v1/player` partaient vides → 400. Correctif dans `mods/features/standaloneUserscript.js` (reisxd/TizenTube#666).
2. **Userscript local** : le service sert le build de `mods/` au lieu de jsDelivr (service + `utils/injector.js`).
3. **« Launch Service failed: UnknownError » sur le Salon** — 2 causes :
   - certificat distributeur **Public** → refait en **Partner** (Certificate Manager, privilège Partner, DUID saisi à la main dans « Add individual » si la liste est vide ; les champs mot de passe grisés sont normaux) ;
   - le service met **6 à 9 s** à démarrer (Node 12 + userscript de 700 Ko) et `launchAppControl` abandonne avant. `index.html` interroge maintenant `getState` toutes les 500 ms pendant 30 s avant d'afficher l'erreur.
   - Piège : après une install, si on lance le service à la main, l'app « marche » et masque le problème. Toujours tester après un **redémarrage de la TV**.
4. **Écran noir sur le Salon** = `HPE_HEADER_OVERFLOW` : YouTube envoie ~11 Ko d'en-têtes sur `/tv` (dont `connection-allowlist-report-only` de 7,4 Ko). Node 12.4 limite à 8 Ko et ignore l'option `maxHeaderSize` par requête.
   → `standalone/service/utils/headerStripAgent.js` : agent HTTPS qui retire les en-têtes inutiles (rapports, origin-trial, CSP, permissions-policy…) du flux TLS **avant** le parseur de Node. Seul le 1er bloc d'en-têtes de chaque socket est filtré, d'où `Connection: close` forcé dans le proxy. Les cookies sont conservés.
   Si un jour YouTube ajoute un autre gros en-tête : l'ajouter à `DROPPED` dans ce fichier.
5. **Miniatures pixellisées** : `enableHqThumbnails` passé à `true` par défaut (`mods/config.js`). `hqifyDeep()` (adblock.js) parcourt toute réponse JSON et remplace chaque liste de miniatures `i.ytimg.com/vi/<id>/(default|mq|hq|sd|hq720|maxres)` par `http://localhost:8100/tizentube/thumb/<id>`. Le service sert la plus grande image existante : `maxresdefault` → `hq720` → `sddefault` → `hqdefault`. Shorts (`oar*`), directs (`_live`) et avatars ne sont pas touchés.
   Si une TV garde des miniatures floues : le réglage « miniatures HD » a pu être enregistré à `false` dans son localStorage → le réactiver dans les paramètres de TizenTube.
6. **Lecteur figé (moulinette) au bout d'un temps variable, sur les 2 TV** : toute la vidéo passe par le proxy (`/cors-bypass/https://…googlevideo.com/…`).
   L'ancien proxy (node-fetch + `pipe`) n'avait aucun timeout vers googlevideo, laissait la réponse ouverte si la connexion amont
   coupait en plein segment (`pipe` ne propage pas l'erreur) et continuait à télécharger les requêtes abandonnées par le lecteur.
   Un segment bloqué = lecteur qui attend indéfiniment. Proxy réécrit avec `http(s).request` (`standalone/service/index.js`) :
   timeout d'inactivité 15 s sur googlevideo (120 s ailleurs), erreur amont → connexion du navigateur coupée (le lecteur réessaie),
   abandon côté navigateur → requête amont annulée, redirections googlevideo gardées dans le proxy, `server.timeout = 0` et
   keep-alive 5 min (Node 12 fermait les sockets inactifs pendant que le navigateur les réutilisait).
   Si ça se reproduit : `curl …/tizentube/stats` juste après pour voir ce qui a échoué.
   → **Insuffisant** : le proxy ne montrait aucune erreur pendant les blocages (voir 8).
8. **Lecteur figé, vraie cause probable = pubs « cousues » dans le flux** (SSDAI / SABR, présent dans `tv-player-ias.js`) :
   le serveur insère la pub dans le média et attend que le lecteur joue la coupure pub ; l'adblock vidait `adPlacements`/`adSlots`,
   donc le lecteur attendait indéfiniment (début de vidéo = pré-roll, milieu = mid-roll, vidéo sans pub = OK). Désormais
   `adblock.js` garde les métadonnées pub quand `daiConfig.enableServerStitchedDai` ou `serverAbrStreamingUrl` est présent, et
   `mods/features/adSkipper.js` passe la pub (muet, vitesse ×16, bouton « Passer », saut à la fin) tant que le lecteur a la classe
   `ad-showing`/`ad-interrupting`. Aussi : le hook `fetch` (`standaloneUserscript.js`) garde le `signal` d'annulation et les options des `Request`.
   Diagnostic : `mods/features/playbackDiagnostics.js` envoie les événements `<video>`/pubs au service →
   `curl …/tizentube/dbg/logs` (lecteur, `ads:kept`, `ad:start/end`) et `curl …/tizentube/dbg/video` (400 dernières requêtes googlevideo).
9. **Vidéos 4K qui ne se lancent pas / image figée sur le Salon** (26/11/2026). Deux causes, toutes deux dans le décodage AV1 du QN85A :
   - **AV1 4K** : la 1re vidéo AV1 4K d'une session se lit, les suivantes restent bloquées (lecteur à 0 s en `readyState` 1,
     ou son qui avance sur une image figée ; `webkitVideoDecodedByteCount` ne bouge plus après ~1 Mo). Recharger la page « répare »
     pour une seule vidéo. Indiquer `width=3840; height=2160` à `addSourceBuffer` n'y change rien. Le **VP9 4K se décode à chaque fois**.
   - **HDR** : la TV répond « oui » à `isTypeSupported` pour l'AV1/VP9 10 bits PQ/HLG, mais l'itag 701 (AV1 4K60 HDR) ne sort aucune image.
   - Piège : le lecteur YouTube ne garde qu'**une famille de codec** (AV1 dès que la TV dit le gérer) ; si l'AV1 d'une vidéo n'existe
     qu'en HDR, refuser le HDR seul le fait tomber en 360p (itag 18) au lieu du VP9 4K SDR (313/315) pourtant fourni par le serveur.
   → `mods/features/blockHdr.js` : `isTypeSupported`/`canPlayType` refusent AV1 et HDR, et `stripHdrFormats()` (appelée dans le hook
   `JSON.parse` d'adblock.js) retire ces formats de `streamingData.adaptiveFormats`. Réglages `disableAv1` / `disableHdr` (défaut `true`,
   dans `mods/config.js`, pas d'UI). Résultat : VP9 4K SDR partout.
   Mesurer le décodage : le compteur d'images (`getVideoPlaybackQuality`) reste à 1 en VP9 sur cette TV, c'est normal ;
   `webkitVideoDecodedByteCount` avance, mais par paliers d'environ 40 s. Les captures canvas de la vidéo sont noires (plan matériel).
   Diagnostic : `dbg/logs` contient maintenant `ms:isTypeSupported`, `ms:addSourceBuffer` et, dans chaque `video:tick`, `info`
   (codec/itag, résolution, qualité, id vidéo).
10. **Écran noir / barre grisée après une mise en veille de la TV** (Salon, 01/12/2026) : l'app a `background-support="enable"`,
   elle survit à la veille, mais au réveil son décodeur vidéo reste cassé (readyState 1, 0 image, même en 1080p et en VP9).
   Recharger la page ne répare pas ; **redémarrer le processus de l'app répare**. La page YouTube n'a pas l'API `tizen`.
   → `mods/features/playbackWatchdog.js` : 15 s sans nouvelle image alors que les données sont là → `POST /tizentube/relaunch?v=<id>&t=<s>`
   au service, puis `history.back()` vers `index.html` qui voit `relaunchPending` dans `getState` et quitte l'app ; le service relance
   l'app avec `v`/`t` (comme un lancement DIAL). Au plus une relance toutes les 3 min. Journal : `watchdog:stuck` / `watchdog:relaunch`,
   et `page:visibilitychange`/`page:load` pour corréler avec la veille. **Pas encore vu en action sur un vrai blocage.**
   **Révision de la 9 (01/12/2026)** : l'AV1 est réautorisé (`blockAv1: false`), ses blocages venaient de la veille. Seul le HDR reste
   refusé dans `isTypeSupported`. `stripHdrFormats()` n'est plus appelée : retirer des formats de la liste SABR cassait la barre du
   lecteur (avance, qualité, vitesse inactives) ; et refuser l'AV1 sans le retirer faisait tomber toutes les vidéos en 360p (itag 18).
11. **Vidéo figée (moulinette, fond noir) juste après un saut SponsorBlock** (Salon, 04/12/2026, Sir Gibsy `tRzbQmrrJcc`, sponsor 251→342 s) :
   SponsorBlock écrivait `video.currentTime` directement. Avec SABR, c'est le lecteur YouTube qui choisit quoi télécharger : il n'apprend
   jamais le saut, donc un saut hors du tampon (tampon [0, 263], saut à 342) attend indéfiniment (`seeking`, readyState 1, aucune requête
   googlevideo pendant 19 min). Le chien de garde ignorait ce cas (`seeking` hors tampon).
   → `mods/utils/seek.js` : `seekVideo(t)` passe par `.html5-video-player`.`seekTo(t, true)` (repli sur `currentTime`). Utilisé par SponsorBlock,
   la commande `SKIP` (`resolveCommand.js`) et les touches 0–9 (`ui.js`). Filet : `playbackWatchdog.js` renvoie le saut via le lecteur s'il reste
   bloqué 10 s hors tampon (`watchdog:seekStuck`). Journal : `seek:player` / `seek:video`. **Règle : ne jamais écrire `video.currentTime` pour sauter.**
7. **Icône** : bouton play rouge façon YouTube, générée par `tools/make-icons.ps1` (`standalone/icon.png` 1024², `icon_16b9.png` 1920×1080).

## À faire / pistes

- Variante Cobalt (recommandée par upstream pour Tizen ≥ 6) jamais essayée : la variante « Old » marche sur le Salon.
- Les certificats Samsung expirent (celui du Salon : 11/11/2027) → à refaire avant.
