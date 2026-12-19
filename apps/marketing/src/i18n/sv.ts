import type { Messages } from "./en";

export const sv: Messages = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. En inofficiell community-fork av T3 Code med inbyggda molnleverantörer för kodagenter.",
    socialImageAlt:
      "CT3 Code: en inofficiell fork av T3 Code med inbyggda molnleverantörer för Claude Code, Codex, Antigravity, OpenCode, Grok Build och Muse Code.",
    homeLabel: "CT3 Codes startsida",
    demo: "Demo",
    cloud: "Moln",
    docs: "Dokumentation",
    releases: "Releaser",
    download: "Ladda ned",
    starsLabel: "Ge CT3 Code en stjärna på GitHub, {stars} stjärnor",
    starOnGithub: "Stjärna på GitHub",
    githubStars: "{stars} GitHub-stjärnor",
    language: "Språk",
    mitLicensed: "MIT-licensierad",
    footerCredit: "CT3 Code · Inofficiell fork av T3 Code av indkhan",
    footerDisclaimer:
      "CT3 Code är en inofficiell community-fork av indkhan, inte ansluten till eller godkänd av T3 Tools, Inc. Releaser finns på github.com/indkhan/ct3code/releases.",
    officialT3: "Officiella T3 Code",
    iosApp: "iOS-app (T3 Code)",
    androidApp: "Android-app (T3 Code)",
    terms: "Villkor",
    privacy: "Integritet",
    security: "Säkerhet",
  },
  home: {
    title: "CT3 Code | Lokala och molnbaserade kodagenter i samma verktyg",
    description:
      "CT3 Code är en inofficiell community-fork av T3 Code av indkhan med inbyggt stöd för Claude Code Cloud, Codex Cloud och Antigravity Cloud.",
    forkBadge: "Inofficiell fork av T3 Code · av indkhan",
    heroTitle: ["Lokala & moln-", "kodagenter,", "en enda yta."],
    heroSub:
      "En inofficiell fork av T3 Code med inbyggda molnleverantörer. Styr Claude Code, Codex och Antigravity lokalt eller i molnet, utan att hoppa mellan separata webbappar.",
    downloadForMac: "Ladda ned för macOS",
    downloadForWindows: "Ladda ned för Windows",
    downloadForLinux: "Ladda ned för Linux",
    downloadForIos: "Ladda ned för iOS",
    downloadForAndroid: "Ladda ned för Android",
    watchDemo: "Se 50s demo",
    demoTitle: "CT3 Code · Genomgång lokalt & i molnet",
    demoPlay: "Spela",
    demoPause: "Pausa",
    demoFullscreen: "Helskärm",
    demoChapters: [
      { label: "En chatt", detail: "Tre molnflikar → en arbetsyta" },
      { label: "Starta i molnet", detail: "Välj Moln, kör i Codex Cloud" },
      { label: "Flytta när som helst", detail: "Dator → moln → ta hem igen" },
      { label: "4 agenter samtidigt", detail: "1 lokal + 3 molnagenter sida vid sida" },
    ],
    sourceLink: "Ja, vi snodde faktiskt koden (lagligt)",
    mobileLine:
      "Fungerar med officiella T3 Code-mobilappen ({ios} · {android}), ansluter direkt till din CT3 Code-server.",
    upstreamLine: "Inofficiell fork av {upstream} ({repo}) · Inte ansluten till T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code kör lokala och molnbaserade agenter från Claude, Codex, Muse och Antigravity i samma arbetsyta",
    forkEyebrow: "Inofficiell fork av T3 Code · av indkhan",
    forkTitle: "Ja, vi snodde faktiskt koden (lagligt).",
    forkBody:
      'T3 Codes webbplats sa bokstavligen "Sno koden (lagligt)" och "Gillar du inte något? Forka det." Så vi gjorde det! Stort tack till T3 Code-teamet (pingdotgg/t3code) för öppen källkod som lät oss lägga till inbyggda molnleverantörer som faktiskt fungerar.',
    forkNote:
      "CT3 Code är en fristående inofficiell fork av indkhan, utan koppling till T3 Tools, Inc. Letar du efter det officiella projektet? Besök {upstream}.",
    cloudEyebrow: "Inbyggda molnleverantörer",
    cloudTitle: "Kör lokalt på datorn. Skicka till molnet med ett klick.",
    cloudBody:
      "Anropa molnagenter direkt från CT3 Codes skrivbords- och webbapp, inga separata flikar för Claude Code Cloud, Codex Cloud eller Antigravity Cloud. Byt läge per tråd, streama svar i realtid, ta hem ändringar lokalt och öppna PR.",
    cloudPoints: [
      "Växla mellan Lokalt + Moln i samma trådvy",
      "Move to Cloud för att lämna över längre körningar",
      "Livestreaming av svar och verktygsframsteg i CT3 Code",
      "Bring Back för lokala diffar eller Open PR direkt",
    ],
    cloudVisualLabel:
      "Illustration av CT3 Codes inbyggda molnleverantörer: Claude Code Cloud, Codex Cloud och Antigravity Cloud med växling mellan lokalt/moln, Move to Cloud, livestreaming, Bring Back och Open PR.",
    cloudModeLocal: "Lokalt",
    cloudModeCloud: "Moln",
    cloudTabParallel: "4 agenter",
    cloudTabMove: "Flytta ⇄ Hem",
    cloudTabStart: "Molnstart",
    cloudStatusStreaming: "Streamar svar · molnsandlåda",
    cloudStatusRunning: "Kör tester · PR klar",
    cloudStatusConnected: "Ansluten · Google-inloggning",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Livestreaming",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Öppna PR",
    endorsementsTitle: "Byggt på T3 Code, omtyckt av över {users} utvecklare",
    endorsementsSub:
      "CT3 Code bygger vidare på den öppna grund som utvecklare redan uppskattar, med inbyggda molnleverantörer ovanpå.",
    endorsementsLabel: "Utvecklarreaktioner på uppströmsprojektet T3 Code",
    readPost: "Läs inlägget från {handle} på X",
    harnessTitle: "Ta med eget abonnemang, lokalt eller i molnet",
    harnessBody:
      "CT3 Code säljer inte vidare tokens. Anslut Claude Code, Codex, Antigravity, OpenCode, Grok Build eller Muse Code med dina befintliga konton, lokalt eller i molnet.",
    googleSignIn: "Inloggning med Google",
    localAndCloud: "Lokalt + Moln",
    harnessPoints: [
      "Inga vidaresålda nycklar. Inga påslag.",
      "Byt lokal eller molnmodell mitt i en tråd.",
      "Inbyggda molnsessioner med livestreaming.",
    ],
    gitVisualLabel:
      "Illustration av Git-flödet i CT3 Code: granska en diff, committa och pusha ändringar och öppna en pull request.",
    prReady: "Klar",
    prCommits: "3 commits",
    viewDiff: "Visa diff",
    openPullRequest: "Öppna pull request",
    commitPush: "Commit & push",
    gitTitle: "En knapp för commit, push och PR.",
    gitBody:
      "Varje lokal tråd eller molntråd skriver till sin egen gren. Granska diffar inline, hämta hem molnarbete med Bring Back och öppna PR på GitHub.",
    gitPoints: [
      "Automatiskt genererade PR-titlar och -beskrivningar",
      "Granska diffen direkt innan du pushar",
      "Hämta hem molnändringar med Bring Back eller öppna PR direkt",
      "Fungerar med din befintliga GitHub-inloggning",
    ],
    openTitle: "Vi forkade T3 Code. Forka CT3 Code också.",
    openPoints: [
      { lead: "Ändra gränssnittet.", rest: "Ge varje yta den stil du vill ha." },
      {
        lead: "Lägg till en lokal eller molnbaserad agent.",
        rest: "Koppla in egna verktyg, modeller och flöden.",
      },
      {
        lead: "Släpp ditt eget bygge.",
        rest: "Hosta det själv eller distribuera din egen fork.",
      },
    ],
    stars: "{stars} stjärnor",
    forkOnGithub: "Forka CT3 Code på GitHub",
    browseSource: "Visa källkoden",
    upstreamSource: "Uppströms pingdotgg/t3code",
    ctaTitle: "Lokal fart. Molnskala. En arbetsyta.",
    ctaSub:
      "CT3 Code är en gratis, MIT-licensierad, inofficiell fork av T3 Code med inbyggda molnleverantörer. Installera det, anslut dina konton och sätt igång.",
    otherPlatforms: "Andra plattformar",
  },
  download: {
    title: "Ladda ned CT3 Code för macOS, Windows och Linux | CT3 Code",
    description:
      "Ladda ned CT3 Code (inofficiell fork av T3 Code av indkhan) för macOS, Windows eller Linux från github.com/indkhan/ct3code/releases.",
    breadcrumb: "Ladda ned",
    heading: "Ladda ned CT3 Code",
    forkNotice:
      "Inofficiell community-fork av indkhan, inte ansluten till T3 Tools, Inc. Alla releaser för CT3 Code finns på {releases}. Letar du efter officiella T3 Code? Besök {upstream}.",
    channelLabel: "Releasekanal",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "Har du en Mac med Intel? {link}.",
    intelLink: "Ladda ned x64-bygget",
    linuxNote:
      "Installera .deb-paketet eller kör AppImage-filen direkt för att få uppdateringar i appen. Uppackade kopior kan inte uppdatera sig själva.",
    mobile: "Mobil (T3 Code-appen)",
    mobileNote:
      "Den officiella T3 Code-mobilappen för iOS och Android ansluter smidigt och direkt till din CT3 Code-server:",
    iphoneIpad: "iPhone & iPad",
    terminal: "Terminal",
    tryOnce: "Eller bygg och kör CT3 Code direkt från källkoden:",
    allBuilds: "Alla byggen för CT3 Code finns på {link}",
    releasesPage: "releasesidan för indkhan/ct3code på GitHub",
    builtAgo: "Byggd {age}",
    releasesFallback: "Visa releaser på GitHub",
    copyCommand: "Kopiera",
    copiedCommand: "Kopierad",
  },
};
