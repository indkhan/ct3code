import type { Messages } from "./en";

export const ptBR: Messages = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. Um fork comunitário não oficial do T3 Code com provedores nativos em nuvem para agentes de programação.",
    socialImageAlt:
      "CT3 Code: um fork não oficial do T3 Code com provedores nativos em nuvem para Claude Code, Codex, Antigravity, OpenCode, Grok Build e Muse Code.",
    homeLabel: "Página inicial do CT3 Code",
    demo: "Demo",
    cloud: "Nuvem",
    docs: "Docs",
    releases: "Releases",
    download: "Baixar",
    starsLabel: "Dê uma estrela ao CT3 Code no GitHub, {stars} estrelas",
    starOnGithub: "Estrela no GitHub",
    githubStars: "{stars} estrelas no GitHub",
    language: "Idioma",
    mitLicensed: "Licença MIT",
    footerCredit: "CT3 Code · Fork não oficial do T3 Code por indkhan",
    footerDisclaimer:
      "CT3 Code é um fork comunitário não oficial feito por indkhan, sem afiliação ou endosso da T3 Tools, Inc. Os lançamentos ficam em github.com/indkhan/ct3code/releases.",
    officialT3: "T3 Code oficial",
    iosApp: "App iOS (T3 Code)",
    androidApp: "App Android (T3 Code)",
    terms: "Termos",
    privacy: "Privacidade",
    security: "Segurança",
  },
  home: {
    title: "CT3 Code | Agentes locais e na nuvem em um só painel",
    description:
      "CT3 Code é um fork comunitário não oficial do T3 Code por indkhan com provedores nativos Claude Code Cloud, Codex Cloud e Antigravity Cloud.",
    forkBadge: "Fork não oficial do T3 Code · por indkhan",
    heroTitle: ["Agentes locais", "e na nuvem,", "uma só interface."],
    heroSub:
      "Um fork não oficial do T3 Code com provedores nativos em nuvem. Orquestre Claude Code, Codex e Antigravity localmente ou na nuvem, sem ficar trocando de abas em apps web separados.",
    downloadForMac: "Baixar para macOS",
    downloadForWindows: "Baixar para Windows",
    downloadForLinux: "Baixar para Linux",
    downloadForIos: "Baixar para iOS",
    downloadForAndroid: "Baixar para Android",
    watchDemo: "Ver demo de 50s",
    demoTitle: "CT3 Code · Tour local e nuvem",
    demoPlay: "Reproduzir",
    demoPause: "Pausar",
    demoFullscreen: "Tela cheia",
    demoChapters: [
      { label: "Um só chat", detail: "Três abas na nuvem → um espaço" },
      { label: "Comece na nuvem", detail: "Escolha Nuvem e rode no Codex Cloud" },
      { label: "Mova quando quiser", detail: "Notebook → nuvem → trazer de volta" },
      { label: "4 agentes juntos", detail: "1 local + 3 na nuvem lado a lado" },
    ],
    sourceLink: "Sim, nós realmente roubamos o código (legalmente)",
    mobileLine:
      "Funciona com o app móvel oficial do T3 Code ({ios} · {android}), conecta diretamente ao seu servidor CT3 Code.",
    upstreamLine: "Fork não oficial de {upstream} ({repo}) · Sem afiliação com a T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code executando agentes locais e em nuvem do Claude, Codex, Muse e Antigravity em um só espaço",
    forkEyebrow: "Fork não oficial do T3 Code · por indkhan",
    forkTitle: "Sim, nós realmente roubamos o código (legalmente).",
    forkBody:
      'O site do T3 Code disse literalmente "Roube nosso código (legalmente)" e "Se não gostar de algo, faça um fork." Então fizemos! Muito obrigado à equipe do T3 Code (pingdotgg/t3code) por mantê-lo open source e nos deixar adicionar provedores nativos em nuvem que funcionam de verdade.',
    forkNote:
      "CT3 Code é um fork comunitário independente feito por indkhan, sem afiliação ou endosso da T3 Tools, Inc. Procurando o projeto oficial? Visite {upstream}.",
    cloudEyebrow: "Provedores nativos em nuvem",
    cloudTitle: "Rode local no notebook. Envie para a nuvem em um clique.",
    cloudBody:
      "Chame agentes em nuvem direto da interface desktop ou web do CT3 Code, sem abrir abas separadas para Claude Code Cloud, Codex Cloud ou Antigravity Cloud. Troque de modo por thread, acompanhe respostas ao vivo, traga diffs para o local e abra um PR.",
    cloudPoints: [
      "Troca Local + Nuvem no mesmo compositor de thread",
      "Move to Cloud para delegar tarefas demoradas",
      "Respostas e progresso em streaming ao vivo no CT3 Code",
      "Bring Back para diffs locais ou Open PR direto",
    ],
    cloudVisualLabel:
      "Ilustração dos provedores nativos em nuvem do CT3 Code: Claude Code Cloud, Codex Cloud e Antigravity Cloud com troca local/nuvem, Move to Cloud, streaming ao vivo, Bring Back e Open PR.",
    cloudModeLocal: "Local",
    cloudModeCloud: "Nuvem",
    cloudTabParallel: "4 agentes",
    cloudTabMove: "Mover ⇄ Voltar",
    cloudTabStart: "Início nuvem",
    cloudStatusStreaming: "Transmitindo resposta · sandbox na nuvem",
    cloudStatusRunning: "Executando testes · PR pronto",
    cloudStatusConnected: "Conectado · Login com Google",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Streaming ao vivo",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Abrir PR",
    endorsementsTitle: "Baseado no T3 Code, usado por mais de {users} devs",
    endorsementsSub:
      "O CT3 Code herda a base open source que os desenvolvedores já adoram, e adiciona provedores nativos em nuvem por cima.",
    endorsementsLabel: "Reações de desenvolvedores ao projeto upstream T3 Code",
    readPost: "Ler o post de {handle} no X",
    harnessTitle: "Traga sua própria assinatura, local ou nuvem",
    harnessBody:
      "O CT3 Code não revende tokens. Conecte Claude Code, Codex, Antigravity, OpenCode, Grok Build ou Muse Code com as contas que você já tem, localmente ou na nuvem.",
    googleSignIn: "Login com Google",
    localAndCloud: "Local + Nuvem",
    harnessPoints: [
      "Sem revenda de chaves nem taxas extras.",
      "Troque modelos locais ou na nuvem no meio da thread.",
      "Sessões nativas na nuvem com streaming ao vivo.",
    ],
    gitVisualLabel:
      "Ilustração do fluxo de Git no CT3 Code: revisar um diff, fazer commit e push das alterações e abrir um pull request.",
    prReady: "Pronto",
    prCommits: "3 commits",
    viewDiff: "Ver diff",
    openPullRequest: "Abrir pull request",
    commitPush: "Commit e push",
    gitTitle: "Um botão para fazer commit, push e abrir um PR.",
    gitBody:
      "Cada thread local ou na nuvem escreve no seu próprio branch. Revise diffs inline, traga trabalho da nuvem com Bring Back e abra o PR no GitHub.",
    gitPoints: [
      "Títulos e descrições de PR gerados automaticamente",
      "Revisão do diff inline antes do push",
      "Traga alterações da nuvem com Bring Back ou abra o PR direto",
      "Funciona com a sua autenticação atual do GitHub",
    ],
    openTitle: "Fizemos fork do T3 Code. Faça fork do CT3 Code também.",
    openPoints: [
      { lead: "Mude a interface.", rest: "Redesenhe cada tela do seu jeito." },
      {
        lead: "Adicione um agente local ou na nuvem.",
        rest: "Integre suas próprias ferramentas, modelos e fluxos.",
      },
      {
        lead: "Lance sua própria versão.",
        rest: "Hospede por conta própria ou distribua seu próprio fork.",
      },
    ],
    stars: "{stars} estrelas",
    forkOnGithub: "Fazer fork do CT3 Code no GitHub",
    browseSource: "Ver o código",
    upstreamSource: "Upstream pingdotgg/t3code",
    ctaTitle: "Velocidade local. Escala na nuvem. Um só espaço.",
    ctaSub:
      "O CT3 Code é um fork não oficial, gratuito e sob licença MIT do T3 Code com provedores nativos em nuvem. Instale, conecte suas contas e deixe seus agentes trabalharem.",
    otherPlatforms: "Outras plataformas",
  },
  download: {
    title: "Baixe o CT3 Code para macOS, Windows e Linux | CT3 Code",
    description:
      "Baixe o CT3 Code (fork não oficial do T3 Code por indkhan) para macOS, Windows ou Linux em github.com/indkhan/ct3code/releases.",
    breadcrumb: "Baixar",
    heading: "Baixar o CT3 Code",
    forkNotice:
      "Fork comunitário não oficial por indkhan, sem afiliação com a T3 Tools, Inc. Todas as releases do CT3 Code estão em {releases}. Procurando o T3 Code oficial? Visite {upstream}.",
    channelLabel: "Canal de versões",
    stable: "Estável",
    nightly: "Nightly",
    intelNote: "Tem um Mac com Intel? {link}.",
    intelLink: "Baixe a versão x64",
    linuxNote:
      "Para atualizar pelo aplicativo, instale o pacote .deb ou execute o AppImage diretamente. Cópias extraídas não podem se atualizar sozinhas.",
    mobile: "Mobile (app T3 Code)",
    mobileNote:
      "O aplicativo móvel oficial do T3 Code para iOS e Android conecta-se diretamente ao seu servidor CT3 Code:",
    iphoneIpad: "iPhone e iPad",
    terminal: "Terminal",
    tryOnce: "Ou compile e rode o CT3 Code direto do código-fonte:",
    allBuilds: "Todas as versões do CT3 Code estão na {link}",
    releasesPage: "página de releases do indkhan/ct3code no GitHub",
    builtAgo: "Compilado {age}",
    releasesFallback: "Ver releases no GitHub",
    copyCommand: "Copiar",
    copiedCommand: "Copiado",
  },
};
