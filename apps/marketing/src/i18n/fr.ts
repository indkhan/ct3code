import type { Messages } from "./en";

export const fr: Messages = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. Un fork communautaire non officiel de T3 Code avec des fournisseurs cloud natifs pour agents de codage.",
    socialImageAlt:
      "CT3 Code : un fork non officiel de T3 Code avec fournisseurs cloud natifs pour Claude Code, Codex, Antigravity, OpenCode, Grok Build et Muse Code.",
    homeLabel: "Accueil CT3 Code",
    demo: "Démo",
    cloud: "Cloud",
    docs: "Docs",
    releases: "Releases",
    download: "Télécharger",
    starsLabel: "Mettre une étoile à CT3 Code sur GitHub, {stars} étoiles",
    starOnGithub: "Étoile sur GitHub",
    githubStars: "{stars} étoiles sur GitHub",
    language: "Langue",
    mitLicensed: "Licence MIT",
    footerCredit: "CT3 Code · Fork non officiel de T3 Code par indkhan",
    footerDisclaimer:
      "CT3 Code est un fork communautaire non officiel par indkhan, non affilié ni approuvé par T3 Tools, Inc. Les versions sont hébergées sur github.com/indkhan/ct3code/releases.",
    officialT3: "T3 Code officiel",
    iosApp: "App iOS (T3 Code)",
    androidApp: "App Android (T3 Code)",
    terms: "Conditions",
    privacy: "Confidentialité",
    security: "Sécurité",
  },
  home: {
    title: "CT3 Code | Agents de codage locaux et cloud dans un même poste",
    description:
      "CT3 Code est un fork communautaire non officiel de T3 Code par indkhan avec Claude Code Cloud, Codex Cloud et Antigravity Cloud intégrés.",
    forkBadge: "Fork non officiel de T3 Code · par indkhan",
    heroTitle: ["Agents locaux", "et cloud,", "une seule interface."],
    heroSub:
      "Un fork non officiel de T3 Code avec fournisseurs cloud natifs. Orchestrez Claude Code, Codex et Antigravity en local ou dans le cloud, sans jongler entre des applis web séparées.",
    downloadForMac: "Télécharger pour macOS",
    downloadForWindows: "Télécharger pour Windows",
    downloadForLinux: "Télécharger pour Linux",
    downloadForIos: "Télécharger pour iOS",
    downloadForAndroid: "Télécharger pour Android",
    watchDemo: "Voir la démo (50s)",
    demoTitle: "CT3 Code · Aperçu local & cloud",
    demoPlay: "Lire",
    demoPause: "Pause",
    demoFullscreen: "Plein écran",
    demoChapters: [
      { label: "Un seul chat", detail: "Trois onglets cloud → un espace" },
      { label: "Lancer dans le cloud", detail: "Choisissez Cloud, lancez dans Codex Cloud" },
      { label: "Basculer à tout moment", detail: "Laptop → cloud → retour local" },
      { label: "4 agents ensemble", detail: "1 local + 3 agents cloud côte à côte" },
    ],
    sourceLink: "Oui, on a vraiment volé le code (légalement)",
    mobileLine:
      "Compatible avec l'app mobile officielle T3 Code ({ios} · {android}), se connecte directement à votre serveur CT3 Code.",
    upstreamLine: "Fork non officiel de {upstream} ({repo}) · Non affilié à T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code exécutant des agents locaux et cloud Claude, Codex, Muse et Antigravity dans un seul espace",
    forkEyebrow: "Fork non officiel de T3 Code · par indkhan",
    forkTitle: "Oui, on a vraiment volé le code (légalement).",
    forkBody:
      "Le site de T3 Code disait littéralement « Volez notre code (légalement) » et « Si quelque chose ne vous plaît pas, forkez-le. » Alors on l'a fait ! Un immense merci à l'équipe T3 Code (pingdotgg/t3code) pour l'open source qui nous a permis d'ajouter des fournisseurs cloud natifs qui fonctionnent vraiment.",
    forkNote:
      "CT3 Code est un fork communautaire indépendant par indkhan, non affilié ni soutenu par T3 Tools, Inc. Vous cherchez le projet officiel ? Visitez {upstream}.",
    cloudEyebrow: "Fournisseurs Cloud natifs",
    cloudTitle: "Exécutez en local. Basculez dans le cloud en un clic.",
    cloudBody:
      "Appelez des agents cloud directement depuis l'interface desktop ou web de CT3 Code, sans onglets séparés pour Claude Code Cloud, Codex Cloud ou Antigravity Cloud. Changez de mode par fil, streamez les réponses en direct, rapatriez les diffs et ouvrez une PR.",
    cloudPoints: [
      "Bascule Local + Cloud dans le même compositeur de fil",
      "Move to Cloud pour déléguer les tâches longues",
      "Réponses et progression en direct dans CT3 Code",
      "Bring Back en local ou ouverture de PR en un clic",
    ],
    cloudVisualLabel:
      "Illustration des fournisseurs cloud natifs de CT3 Code : Claude Code Cloud, Codex Cloud et Antigravity Cloud avec bascule local/cloud, Move to Cloud, streaming en direct, Bring Back et Open PR.",
    cloudModeLocal: "Local",
    cloudModeCloud: "Cloud",
    cloudTabParallel: "4 agents",
    cloudTabMove: "Aller ⇄ Retour",
    cloudTabStart: "Départ Cloud",
    cloudStatusStreaming: "Réponse en direct · sandbox cloud",
    cloudStatusRunning: "Tests en cours · PR prête",
    cloudStatusConnected: "Connecté · Connexion Google",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Streaming direct",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Ouvrir PR",
    endorsementsTitle: "Basé sur T3 Code, adopté par plus de {users} devs",
    endorsementsSub:
      "CT3 Code reprend la base open source plébiscitée par les développeurs et y ajoute des fournisseurs cloud natifs.",
    endorsementsLabel: "Avis de développeurs sur le projet upstream T3 Code",
    readPost: "Lire le post de {handle} sur X",
    harnessTitle: "Apportez votre abonnement, local ou cloud",
    harnessBody:
      "CT3 Code ne revend pas de tokens. Branchez Claude Code, Codex, Antigravity, OpenCode, Grok Build ou Muse Code avec vos comptes existants, en local ou dans le cloud.",
    googleSignIn: "Connexion Google",
    localAndCloud: "Local + Cloud",
    harnessPoints: [
      "Aucune clé revendue. Aucune marge cachée.",
      "Changez de modèle local ou cloud en cours de fil.",
      "Sessions cloud natives avec streaming en direct.",
    ],
    gitVisualLabel:
      "Illustration du flux Git de CT3 Code : relire un diff, commiter et pousser les modifications, puis ouvrir une pull request.",
    prReady: "Prête",
    prCommits: "3 commits",
    viewDiff: "Voir le diff",
    openPullRequest: "Ouvrir la pull request",
    commitPush: "Commit et push",
    gitTitle: "Un bouton pour commiter, pousser et ouvrir une PR.",
    gitBody:
      "Chaque fil local ou cloud écrit proprement sur sa propre branche. Relisez les diffs, rapatriez les changements cloud avec Bring Back et ouvrez la PR sur GitHub.",
    gitPoints: [
      "Titres et descriptions de PR générés automatiquement",
      "Revue du diff intégrée avant de pousser",
      "Rapatriement cloud (Bring Back) ou ouverture de PR directe",
      "Fonctionne avec votre authentification GitHub actuelle",
    ],
    openTitle: "On a forké T3 Code. Forkez CT3 Code aussi.",
    openPoints: [
      { lead: "Changez l'interface.", rest: "Personnalisez chaque écran à votre goût." },
      {
        lead: "Ajoutez un agent local ou cloud.",
        rest: "Branchez vos propres outils, modèles et workflows.",
      },
      {
        lead: "Publiez votre propre version.",
        rest: "Hébergez-la vous-même ou distribuez votre propre fork.",
      },
    ],
    stars: "{stars} étoiles",
    forkOnGithub: "Forker CT3 Code sur GitHub",
    browseSource: "Parcourir le code",
    upstreamSource: "Upstream pingdotgg/t3code",
    ctaTitle: "Vitesse locale. Échelle cloud. Un seul espace.",
    ctaSub:
      "CT3 Code est un fork non officiel, gratuit et sous licence MIT de T3 Code avec fournisseurs cloud natifs. Installez-le, connectez vos comptes et lancez vos agents.",
    otherPlatforms: "Autres plateformes",
  },
  download: {
    title: "Télécharger CT3 Code pour macOS, Windows et Linux | CT3 Code",
    description:
      "Téléchargez CT3 Code (fork non officiel de T3 Code par indkhan) pour macOS, Windows ou Linux depuis github.com/indkhan/ct3code/releases.",
    breadcrumb: "Télécharger",
    heading: "Télécharger CT3 Code",
    forkNotice:
      "Fork communautaire non officiel par indkhan, non affilié à T3 Tools, Inc. Toutes les releases CT3 Code sont hébergées sur {releases}. Vous cherchez T3 Code officiel ? Visitez {upstream}.",
    channelLabel: "Canal de publication",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "Sur un Mac Intel ? {link}.",
    intelLink: "Téléchargez la version x64",
    linuxNote:
      "Pour les mises à jour intégrées, installez le paquet .deb ou lancez directement l’AppImage. Les copies extraites ne peuvent pas se mettre à jour seules.",
    mobile: "Mobile (app T3 Code)",
    mobileNote:
      "L'application mobile officielle T3 Code sur iOS et Android se connecte directement et sans effort à votre serveur CT3 Code :",
    iphoneIpad: "iPhone et iPad",
    terminal: "Terminal",
    tryOnce: "Ou compilez et lancez CT3 Code depuis les sources :",
    allBuilds: "Toutes les versions CT3 Code sont hébergées sur la {link}",
    releasesPage: "page des releases GitHub d'indkhan/ct3code",
    builtAgo: "Compilé {age}",
    releasesFallback: "Voir les releases sur GitHub",
    copyCommand: "Copier",
    copiedCommand: "Copié",
  },
};
