// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. An unofficial community fork of T3 Code with native cloud providers for coding agents.",
    socialImageAlt:
      "CT3 Code: an unofficial fork of T3 Code with native cloud providers for Claude Code, Codex, Antigravity, OpenCode, Grok Build, and Muse Code.",
    homeLabel: "CT3 Code home",
    demo: "Demo",
    cloud: "Cloud",
    docs: "Docs",
    releases: "Releases",
    download: "Download",
    starsLabel: "Star CT3 Code on GitHub, {stars} stars",
    starOnGithub: "Star on GitHub",
    githubStars: "{stars} GitHub stars",
    language: "Language",
    mitLicensed: "MIT licensed",
    footerCredit: "CT3 Code · Unofficial fork of T3 Code by indkhan",
    footerDisclaimer:
      "CT3 Code is an unofficial community fork by indkhan, not affiliated with or endorsed by T3 Tools, Inc. Releases are hosted on github.com/indkhan/ct3code/releases.",
    officialT3: "Official T3 Code",
    iosApp: "iOS app (T3 Code)",
    androidApp: "Android app (T3 Code)",
    terms: "Terms",
    privacy: "Privacy",
    security: "Security",
  },
  home: {
    title: "CT3 Code | Local & cloud coding agents in one control plane",
    description:
      "CT3 Code is an unofficial community fork of T3 Code by indkhan with native Claude Code Cloud, Codex Cloud, and Antigravity Cloud providers.",
    forkBadge: "Unofficial fork of T3 Code · by indkhan",
    heroTitle: ["Local & cloud", "coding agents,", "one surface."],
    heroSub:
      "An unofficial fork of T3 Code with native cloud providers. Orchestrate Claude Code, Codex, and Antigravity locally or in the cloud, without juggling separate provider web apps.",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    downloadForIos: "Download for iOS",
    downloadForAndroid: "Download for Android",
    watchDemo: "Watch 50s demo",
    demoTitle: "CT3 Code · Local & cloud walkthrough",
    demoPlay: "Play",
    demoPause: "Pause",
    demoFullscreen: "Fullscreen",
    demoChapters: [
      { label: "One chat", detail: "Three cloud tabs → one workspace" },
      { label: "Start in cloud", detail: "Pick Cloud, run in Codex cloud" },
      { label: "Move anytime", detail: "Laptop → cloud → bring back" },
      { label: "4 agents at once", detail: "Local + 3 cloud agents side by side" },
    ],
    sourceLink: "Yes, we actually stole the code (legally)",
    mobileLine:
      "Works with the official T3 Code mobile app ({ios} · {android}), connects directly to your CT3 Code server.",
    upstreamLine: "Unofficial fork of {upstream} ({repo}) · Not affiliated with T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code running local and cloud Claude, Codex, Muse, and Antigravity agents in one workspace",
    forkEyebrow: "Unofficial fork of T3 Code · by indkhan",
    forkTitle: "Yes, we actually stole the code (legally).",
    forkBody:
      'T3 Code\'s website literally told us "Steal our code (legally)" and "If you don\'t like something, fork it." So we did! Huge thank you to the T3 Code team (pingdotgg/t3code) for keeping it open source and letting us steal it to add native cloud providers that actually work.',
    forkNote:
      "CT3 Code is an independent community fork by indkhan, not affiliated with or endorsed by T3 Tools, Inc. Looking for the official upstream project? Visit {upstream}.",
    cloudEyebrow: "Native Cloud Providers",
    cloudTitle: "Run local on your laptop. Dispatch to the cloud in one click.",
    cloudBody:
      "Call cloud-running agents directly from CT3 Code's desktop and web UI, no separate browser tabs for Claude Code Cloud, Codex Cloud, or Antigravity Cloud. Switch modes per thread, stream live replies, bring changes back locally, and open a PR.",
    cloudPoints: [
      "Local + Cloud switching in the same thread composer",
      "Move to Cloud to hand off long-running tasks",
      "Live streaming replies and tool progress in CT3 Code",
      "Bring Back diffs locally or Open PR directly",
    ],
    cloudVisualLabel:
      "Illustration of CT3 Code native cloud providers: Claude Code Cloud, Codex Cloud, and Antigravity Cloud with local and cloud switching, Move to Cloud, live streaming replies, Bring Back, and Open PR.",
    cloudModeLocal: "Local",
    cloudModeCloud: "Cloud",
    cloudTabParallel: "4 agents",
    cloudTabMove: "Move ⇄ Back",
    cloudTabStart: "Start in Cloud",
    cloudStatusStreaming: "Streaming reply · cloud sandbox",
    cloudStatusRunning: "Running tests · PR ready",
    cloudStatusConnected: "Connected · Google sign-in",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Live streaming",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Open PR",
    endorsementsTitle: "Built on T3 Code, loved by over {users} devs",
    endorsementsSub:
      "CT3 Code inherits the open-source foundation developers already rave about, and adds native cloud providers on top.",
    endorsementsLabel: "Developer reactions to upstream T3 Code",
    readPost: "Read {handle}'s post on X",
    harnessTitle: "Bring your own sub, local or cloud",
    harnessBody:
      "CT3 Code doesn't resell tokens. Plug in Claude Code, Codex, Antigravity, OpenCode, Grok Build, or Muse Code with the accounts you already have, locally or in the cloud.",
    googleSignIn: "Google sign-in",
    localAndCloud: "Local + Cloud",
    harnessPoints: [
      "No keys resold. No middleman markups.",
      "Switch local or cloud models mid-thread.",
      "Native cloud sessions with live streaming.",
    ],
    gitVisualLabel:
      "Illustration of the CT3 Code Git workflow: review a diff, commit and push changes, and open a pull request.",
    prReady: "Ready",
    prCommits: "3 commits",
    viewDiff: "View diff",
    openPullRequest: "Open pull request",
    commitPush: "Commit & push",
    gitTitle: "One button to commit, push, and make a PR.",
    gitBody:
      "Every local or cloud thread writes cleanly to its own branch. Review diffs inline, Bring Back cloud work, and open the PR on GitHub with a generated title, body, and changelog.",
    gitPoints: [
      "Auto-generated PR titles & bodies",
      "Inline diff review before you push",
      "Bring Back cloud changes or Open PR directly",
      "Works with your existing GitHub auth",
    ],
    openTitle: "We forked T3 Code. Fork CT3 Code too.",
    openPoints: [
      { lead: "Change the UI.", rest: "Restyle every surface to match your taste." },
      { lead: "Add a local or cloud agent.", rest: "Wire in your own tools, models, and flows." },
      { lead: "Ship your own build.", rest: "Self-host it or distribute your own fork." },
    ],
    stars: "{stars} stars",
    forkOnGithub: "Fork CT3 Code on GitHub",
    browseSource: "Browse source",
    upstreamSource: "Upstream pingdotgg/t3code",
    ctaTitle: "Local speed. Cloud scale. One workspace.",
    ctaSub:
      "CT3 Code is a free, MIT-licensed, unofficial fork of T3 Code with native cloud providers. Install it, connect your accounts, and let your local and cloud agents get to work.",
    otherPlatforms: "Other platforms",
  },
  download: {
    title: "Download CT3 Code for macOS, Windows, and Linux | CT3 Code",
    description:
      "Download CT3 Code (unofficial fork of T3 Code by indkhan) for macOS, Windows, or Linux from github.com/indkhan/ct3code/releases.",
    breadcrumb: "Download",
    heading: "Download CT3 Code",
    forkNotice:
      "Unofficial community fork by indkhan, not affiliated with T3 Tools, Inc. All CT3 Code releases are hosted on {releases}. Looking for official T3 Code? Visit {upstream}.",
    channelLabel: "Release channel",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "On an Intel Mac? {link}.",
    intelLink: "Download the x64 build",
    linuxNote:
      "For in-app updates, install the .deb or run the AppImage directly. Extracted copies cannot update themselves.",
    mobile: "Mobile (T3 Code app)",
    mobileNote:
      "The official T3 Code mobile app on iOS and Android connects directly to your CT3 Code server seamlessly:",
    iphoneIpad: "iPhone & iPad",
    terminal: "Terminal",
    tryOnce: "Or build and run CT3 Code from source:",
    allBuilds: "All CT3 Code builds are hosted on the {link}",
    releasesPage: "indkhan/ct3code GitHub releases page",
    builtAgo: "Built {age}",
    releasesFallback: "View releases on GitHub",
    copyCommand: "Copy",
    copiedCommand: "Copied",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
