// Polish. Same shape as `en` (see `Messages`). `{name}` placeholders survive translation.
import type { Messages } from "./en";

export const pl: Messages = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. Nieoficjalny fork społecznościowy T3 Code z natywnymi dostawcami chmurowymi dla agentów kodujących.",
    socialImageAlt:
      "CT3 Code: nieoficjalny fork T3 Code z natywnymi dostawcami chmurowymi dla Claude Code, Codex, Antigravity, OpenCode, Grok Build i Muse Code.",
    homeLabel: "Strona główna CT3 Code",
    demo: "Demo",
    cloud: "Chmura",
    docs: "Dokumentacja",
    releases: "Wydania",
    download: "Pobierz",
    starsLabel: "Oznacz CT3 Code gwiazdką na GitHubie, {stars} gwiazdek",
    starOnGithub: "Gwiazdka na GitHubie",
    githubStars: "{stars} gwiazdek na GitHubie",
    language: "Język",
    mitLicensed: "Licencja MIT",
    footerCredit: "CT3 Code · Nieoficjalny fork T3 Code autorstwa indkhan",
    footerDisclaimer:
      "CT3 Code to nieoficjalny fork społecznościowy stworzony przez indkhan, niepowiązany z T3 Tools, Inc. Wszystkie wydania są hostowane na github.com/indkhan/ct3code/releases.",
    officialT3: "Oficjalny T3 Code",
    iosApp: "Aplikacja iOS (T3 Code)",
    androidApp: "Aplikacja Android (T3 Code)",
    terms: "Warunki",
    privacy: "Prywatność",
    security: "Bezpieczeństwo",
  },
  home: {
    title: "CT3 Code | Lokalni i chmurowi agenci kodujący w jednym miejscu",
    description:
      "CT3 Code to nieoficjalny fork T3 Code autorstwa indkhan z natywnymi dostawcami Claude Code Cloud, Codex Cloud i Antigravity Cloud.",
    forkBadge: "Nieoficjalny fork T3 Code · by indkhan",
    heroTitle: ["Lokalni i chmurowi", "agenci kodujący,", "jedna powierzchnia."],
    heroSub:
      "Nieoficjalny fork T3 Code z natywnymi dostawcami chmurowymi. Orkiestruj Claude Code, Codex i Antigravity lokalnie lub w chmurze, bez przełączania się między osobnymi aplikacjami webowymi.",
    downloadForMac: "Pobierz na macOS",
    downloadForWindows: "Pobierz na Windows",
    downloadForLinux: "Pobierz na Linuksa",
    downloadForIos: "Pobierz na iOS",
    downloadForAndroid: "Pobierz na Androida",
    watchDemo: "Zobacz demo (50s)",
    demoTitle: "CT3 Code · Przegląd lokalnie i w chmurze",
    demoPlay: "Odtwórz",
    demoPause: "Pauza",
    demoFullscreen: "Pełny ekran",
    demoChapters: [
      { label: "Jeden czat", detail: "Trzy karty chmurowe → jeden obszar" },
      { label: "Start w chmurze", detail: "Wybierz Chmurę, uruchom w Codex Cloud" },
      { label: "Przenoś kiedy chcesz", detail: "Laptop → chmura → powrót lokalny" },
      { label: "4 agentów naraz", detail: "1 lokalny + 3 chmurowych obok siebie" },
    ],
    sourceLink: "Tak, naprawdę ukradliśmy kod (legalnie)",
    mobileLine:
      "Działa z oficjalną aplikacją mobilną T3 Code ({ios} · {android}), łączy się bezpośrednio z Twoim serwerem CT3 Code.",
    upstreamLine: "Nieoficjalny fork {upstream} ({repo}) · Niepowiązany z T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code uruchamiający lokalnych i chmurowych agentów Claude, Codex, Muse i Antigravity w jednym obszarze roboczym",
    forkEyebrow: "Nieoficjalny fork T3 Code · by indkhan",
    forkTitle: "Tak, naprawdę ukradliśmy kod (legalnie).",
    forkBody:
      "Strona T3 Code dosłownie mówiła nam „Ukradnij nasz kod (legalnie)” i „Nie podoba Ci się coś? Sforkuj to.” Więc to zrobiliśmy! Ogromne podziękowania dla zespołu T3 Code (pingdotgg/t3code) za open source i możliwość dodania natywnych dostawców chmurowych, którzy naprawdę działają.",
    forkNote:
      "CT3 Code to niezależny fork społecznościowy autorstwa indkhan, niepowiązany ani niepopierany przez T3 Tools, Inc. Szukasz oficjalnego projektu? Odwiedź {upstream}.",
    cloudEyebrow: "Natywni dostawcy chmurowi",
    cloudTitle: "Działaj lokalnie. Przenieś do chmury jednym kliknięciem.",
    cloudBody:
      "Wywołuj agentów w chmurze prosto z aplikacji desktopowej lub webowej CT3 Code, bez osobnych kart dla Claude Code Cloud, Codex Cloud czy Antigravity Cloud. Przełączaj tryby w wątku, streamuj odpowiedzi na żywo, sprowadzaj zmiany lokalnie i otwieraj PR.",
    cloudPoints: [
      "Przełączanie Lokalnie + Chmura w tym samym kompozytorze",
      "Move to Cloud do przekazywania długich zadań",
      "Streaming odpowiedzi i postępu narzędzi na żywo w CT3 Code",
      "Bring Back dla lokalnych diffów albo bezpośrednie Open PR",
    ],
    cloudVisualLabel:
      "Ilustracja natywnych dostawców chmurowych CT3 Code: Claude Code Cloud, Codex Cloud i Antigravity Cloud z przełączaniem lokalnym/chmurowym, Move to Cloud, streamingiem na żywo, Bring Back i Open PR.",
    cloudModeLocal: "Lokalnie",
    cloudModeCloud: "Chmura",
    cloudTabParallel: "4 agentów",
    cloudTabMove: "Przenieś ⇄ Wróć",
    cloudTabStart: "Start w chmurze",
    cloudStatusStreaming: "Streaming odpowiedzi · piaskownica w chmurze",
    cloudStatusRunning: "Testy w toku · PR gotowy",
    cloudStatusConnected: "Połączono · Logowanie Google",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Streaming na żywo",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Otwórz PR",
    endorsementsTitle: "Zbudowany na T3 Code, lubianym przez ponad {users} devów",
    endorsementsSub:
      "CT3 Code dziedziczy fundament open source, za który programiści cenią T3 Code, i dokłada natywnych dostawców chmurowych.",
    endorsementsLabel: "Opinie programistów o projekcie upstream T3 Code",
    readPost: "Przeczytaj post {handle} na X",
    harnessTitle: "Przynieś własną subskrypcję, lokalnie lub w chmurze",
    harnessBody:
      "CT3 Code nie odsprzedaje tokenów. Podłącz Claude Code, Codex, Antigravity, OpenCode, Grok Build lub Muse Code z kontami, które już masz, lokalnie i w chmurze.",
    googleSignIn: "Logowanie Google",
    localAndCloud: "Lokalnie + Chmura",
    harnessPoints: [
      "Bez odsprzedaży kluczy i bez narzutów.",
      "Zmieniaj modele lokalne i chmurowe w trakcie wątku.",
      "Natywne sesje chmurowe ze streamingiem na żywo.",
    ],
    gitVisualLabel:
      "Ilustracja przepływu Git w CT3 Code: przegląd diffa, commit i push zmian oraz otwarcie pull requesta.",
    prReady: "Gotowy",
    prCommits: "3 commity",
    viewDiff: "Zobacz diff",
    openPullRequest: "Otwórz pull request",
    commitPush: "Commit i push",
    gitTitle: "Jeden przycisk: commit, push i PR.",
    gitBody:
      "Każdy wątek lokalny lub chmurowy pracuje na własnej gałęzi. Przeglądaj diffy, sprowadzaj pracę z chmury przez Bring Back i otwieraj PR na GitHubie.",
    gitPoints: [
      "Automatycznie generowane tytuły i opisy PR",
      "Przegląd diffa przed pushem",
      "Bring Back dla zmian z chmury lub bezpośrednie Open PR",
      "Działa z Twoim istniejącym logowaniem do GitHuba",
    ],
    openTitle: "Sforkowaliśmy T3 Code. Sforkuj też CT3 Code.",
    openPoints: [
      { lead: "Zmień interfejs.", rest: "Przystosuj każdy ekran do własnego gustu." },
      {
        lead: "Dodaj lokalnego lub chmurowego agenta.",
        rest: "Podłącz własne narzędzia, modele i przepływy.",
      },
      {
        lead: "Wydaj własną wersję.",
        rest: "Hostuj samodzielnie albo rozwijaj własny fork.",
      },
    ],
    stars: "{stars} gwiazdek",
    forkOnGithub: "Forkuj CT3 Code na GitHubie",
    browseSource: "Przeglądaj kod źródłowy",
    upstreamSource: "Upstream pingdotgg/t3code",
    ctaTitle: "Lokalna szybkość. Skala chmury. Jedno narzędzie.",
    ctaSub:
      "CT3 Code to darmowy, nieoficjalny fork T3 Code na licencji MIT z natywnymi dostawcami chmurowymi. Zainstaluj, podłącz konta i zacznij wysyłać kod.",
    otherPlatforms: "Inne platformy",
  },
  download: {
    title: "Pobierz CT3 Code na macOS, Windows i Linux | CT3 Code",
    description:
      "Pobierz CT3 Code (nieoficjalny fork T3 Code autorstwa indkhan) na macOS, Windows lub Linux z github.com/indkhan/ct3code/releases.",
    breadcrumb: "Pobierz",
    heading: "Pobierz CT3 Code",
    forkNotice:
      "Nieoficjalny fork społecznościowy autorstwa indkhan, niepowiązany z T3 Tools, Inc. Wszystkie wydania CT3 Code znajdują się na {releases}. Szukasz oficjalnego T3 Code? Odwiedź {upstream}.",
    channelLabel: "Kanał wydań",
    stable: "Stabilna",
    nightly: "Nightly",
    intelNote: "Masz Maca z Intelem? {link}.",
    intelLink: "Pobierz wersję x64",
    linuxNote:
      "Aby korzystać z aktualizacji w aplikacji, zainstaluj pakiet .deb lub uruchom plik AppImage bezpośrednio. Rozpakowane kopie nie mogą się same aktualizować.",
    mobile: "Mobile (aplikacja T3 Code)",
    mobileNote:
      "Oficjalna aplikacja mobilna T3 Code na iOS i Androida łączy się bezpośrednio z Twoim serwerem CT3 Code:",
    iphoneIpad: "iPhone i iPad",
    terminal: "Terminal",
    tryOnce: "Albo zbuduj i uruchom CT3 Code ze źródeł:",
    allBuilds: "Wszystkie wydania CT3 Code znajdziesz na: {link}",
    releasesPage: "stronie wydań indkhan/ct3code na GitHubie",
    builtAgo: "Zbudowano {age}",
    releasesFallback: "Zobacz wydania na GitHubie",
    copyCommand: "Kopiuj",
    copiedCommand: "Skopiowano",
  },
};
