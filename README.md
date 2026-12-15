# NgBlays - Link Extractor

Extension Microsoft Edge (Manifest V3, TypeScript) qui intercepte les téléchargements,
récupère le lien direct et l'envoie au **downloader** local (NgBlays - Downloader 0.7 ou
plus récent, `http://localhost:8787`) au lieu de laisser Edge télécharger.

---

## 1. Build

Tout passe par Docker : rien n'est installé sur la machine (ni Node ni npm).

```bash
docker compose run --rm --build build   # première fois, ou après un changement du Dockerfile
docker compose run --rm build           # ensuite
```

La commande installe les dépendances si `package-lock.json` a changé, vérifie les types
(`tsc`), lance les tests (`vitest`, motifs et filtres) et construit l'extension dans
`./dist`, puis le container se supprime. Une erreur de type ou un test en échec arrête
le build.

- Autre dossier de sortie : `OUT_DIR=../ngblays-dist docker compose run --rm build`
  (chemin relatif au projet, ou absolu dans le container). Il est vidé à chaque build.
- Container gardé ouvert pour enchaîner les commandes :
  `docker compose up -d --build dev`, puis `docker compose exec dev npm run build`, puis
  `docker compose down`.

## 2. Installation dans Edge

Depuis le catalogue : https://ze-pharaon237.github.io/edge-catalogue/ (mises à jour
automatiques). Pour le développement : `edge://extensions` → **mode développeur** →
**Charger l'extension non empaquetée** → dossier `dist`.

Ensuite :

1. Dans les détails de l'extension : **Autoriser en mode InPrivate**.
2. Épingler l'icône dans la barre d'outils (pratique pour la popup).
3. Options → **Downloader** : **Token** (jeton affiché dans Réglages → API du
   downloader, obligatoire), **Grant** (sans cet accès, le navigateur bloque les appels au
   downloader), puis **Test connection**.
4. Options → **Modules → Datanodes** → **Grant** pour l'accès au site (clics
   automatiques, message dans la page, suivi des onglets).

En développement, après chaque build : bouton **Recharger** de l'extension dans
`edge://extensions`, puis recharger les pages des modules déjà ouvertes.

## 3. Utilisation

### Ce qui se passe à un téléchargement
Filtres généraux (Options → Filters : sites exclus ou inclus, fichiers exclus, taille
minimale), puis le **module** du site décide :

| Action | Effet |
|---|---|
| **Capture** | arrêté dans Edge, envoyé au downloader (mis en attente s'il est injoignable, nouvel essai automatique) |
| **Ask** | téléchargement mis en pause ; tu choisis Capture, Let Edge download ou Cancel (délai et action par défaut dans General) |
| **Ignore** | Edge télécharge normalement |
| **Cancel** | arrêté dans Edge, envoyé nulle part |

Un lien déjà dans l'historique (même URL exacte) n'est pas renvoyé : « Already
captured », avec **Send anyway**. Le supprimer de l'historique permet de le capturer à
nouveau.

### Modules
- **Default** : tous les sites sans module (par défaut : Ignore).
- **Datanodes** (par défaut : Capture) : clique « Continue » puis « Free download ».
  La case Cloudflare est **toujours cochée par toi** ; la voie Premium n'est jamais
  touchée. Encart en haut à gauche de la page : « Last action: … · il y a … ». Option
  pour fermer l'onglet après la capture.

### Suivi dans le downloader
Une fois envoyé, chaque lien affiche l'état que lui donne le downloader : `queued`,
`probing`, `checking`, `downloading` (avec %), `verifying`, `moving`, `paused`, `exists`,
`error`, `done`, puis `removed` s'il est retiré de sa liste. Les pages qui montrent des
liens (popup, fenêtre, historique) suivent le downloader en direct (progression, vitesse,
temps restant) ; sinon l'extension relit les liens suivis à intervalle réglable (Options →
Downloader → Follow downloads : pendant le téléchargement, et pour ceux arrêtés).

Le drapeau **⚑** signale ce qui se règle à la main dans le downloader : fichier déjà
présent (`exists` : télécharger quand même, remplacer ou annuler, dans l'appli), pause,
erreur disque. Le downloader décide lui-même pour les fichiers déjà présents.

### Liens morts
Un téléchargement arrêté sur une erreur de lien ou de réseau (un lien fetchio mort répond
502) attend un nouveau lien, qui reprend le fichier là où il s'est arrêté (le downloader
vérifie que c'est le même fichier) :
- **Update link** (popup, fenêtre, historique) ouvre la page d'origine ; le prochain lien
  capturé depuis cette page est utilisé directement.
- Tout autre lien capturé pendant qu'un lien mort attend amène la question **Use this link
  for a dead download?** (même délai et mêmes canaux que le mode Ask) ; sans réponse, il
  part comme un nouveau téléchargement.
- Une correction à la fois : pendant qu'une question est ouverte, les autres liens partent
  normalement. Un envoi de plusieurs liens d'un coup ne pose pas la question.

### Retour visuel
Options → **Notifications** : pour chaque notification, **Window** (petite fenêtre de
l'extension, silencieuse, qui se ferme seule), **System** (notifications Windows) et
**Page** (encart « Last action » des pages Datanodes), quand le canal le permet. Par
défaut tout va dans la fenêtre, avec la barre de progression des téléchargements ;
option pour garder la fenêtre ouverte jusqu'à la fin du téléchargement.

### Popup
Interrupteur On/Off, état du downloader et liens en attente, questions en attente, site
courant (exclure, inclure, module), envoi manuel (**Send** ou **Open in tabs**, ouverts
un par un), lien mort en attente, 10 derniers liens (état dans le downloader, ⚑,
progression, Update link, copier, renvoyer,
supprimer).

### Clic droit
- sur un lien : **Send to downloader** ; sur un lien Datanodes : **Open in new tab** ;
- sur une sélection : **Choose links in selection…** → liste à cocher dans la fenêtre,
  puis Open in tabs, Send to downloader ou Cancel.

### Options
General, Notifications, Downloader, Filters, Modules, History (liste complète,
filtres, actions groupées, export `.txt` / `.json`), Log (dernières lignes), Import /
export des réglages, Permissions.

## 4. Débogage

- Logs du service worker : `edge://extensions` → l'extension → **service worker**.
  Chaque ligne : `hh:mm:ss.SSS [NgBlays:contexte] …`.
- Les mêmes lignes (service worker, popup, options, fenêtre) : Options → **Log**.
- Logs d'une page Datanodes : la console de la page (F12).
- Niveau de log : Options → General (`debug` pour tout voir).

## 5. Downloader

Projet séparé (appli Windows) ; l'extension n'utilise qu'une partie de son API (0.7) :

| Route | Usage |
|---|---|
| `GET /api/health` → `{status: "ok"}` | santé, sans jeton |
| `POST /api/downloads/batch` `{urls, connections?, parts?}` → `202 {ids}` | envoi ; un lien invalide refuse tout le lot (400), les liens sont alors renvoyés un par un (`POST /api/downloads`) |
| `GET /api/downloads/{id}` (404 = retiré) | suivi par le service worker |
| `POST /api/downloads/{id}/resume` `{url}` → 202 | nouveau lien pour un lien mort ; le résultat arrive par l'état |
| `GET /api/downloads`, `GET /api/events?light=true` (SSE) | affichage en direct dans les pages |

Toutes les routes sauf `/api/health` exigent `Authorization: Bearer <jeton>` ; le flux SSE,
lu avec `EventSource` (qui ne sait pas envoyer d'en-tête), reçoit le jeton dans l'URL
(`?token=`). Le flux n'envoie rien à la connexion : l'état de départ vient de
`GET /api/downloads`, relu à chaque (re)connexion. Le downloader ne répond pas aux requêtes
CORS préalables : l'accès au site (**Grant**) est indispensable. L'extension ne touche ni
aux réglages du downloader, ni à ses téléchargements (sauf le nouveau lien d'un lien mort).

## 6. Développement

```
src/
  manifest.json          permissions, version reprise de package.json
  background/            service worker : capture, envoi, file d'attente, ask, menu,
                         fenêtre, notifications, onglets des modules
  content/core.ts        commun aux scripts de page des modules (clics, encart)
  modules/               un dossier par site + index.ts (liste des modules)
  popup/ options/ window/ pages de l'extension (Preact)
  shared/                réglages, stockage, historique, messages, motifs, logs
  ui/                    thème, composants, styles communs
tests/                   vitest : motifs et filtres
build.mjs                esbuild (un bundle par point d'entrée) + copie des fichiers
```

**Ajouter un site** : créer `src/modules/<site>/module.ts` (pages, détection des
téléchargements, réglages par défaut) et, s'il faut agir dans la page, `content.ts` ;
l'ajouter dans `src/modules/index.ts` (avant `default`) et le script dans `entries` de
`build.mjs`. Réglages propres au module : un petit composant `options.tsx`, déclaré dans
`src/options/modules.tsx`.

Règles du projet : code simple, logs partout, tests seulement pour les motifs et les
filtres, tout dans Docker ; jamais de contournement de captcha.

## 7. Limites connues

- Un service worker MV3 ne garde pas de connexion ouverte : sans page de l'extension
  ouverte, l'état des liens est relu toutes les 30 s au plus tôt (limite des alarmes).
- Les liens envoyés à l'ancien downloader (avant la v2) ne sont plus suivis.
- Deux onglets d'un même module qui cliquent en même temps : le téléchargement est
  rattaché au clic le plus récent.
- Datanodes garde le fichier dans un cookie : les onglets sont ouverts un par un.
- Edge ralentit les onglets en arrière-plan : les clics y sont plus lents.
- Chargée non empaquetée, l'extension a un autre identifiant que la version du
  catalogue : réglages et historique séparés.
