import type { Messages } from "./en";

export const es: Messages = {
  layout: {
    defaultTitle: "CT3 Code",
    defaultDescription:
      "CT3 Code. Un fork comunitario no oficial de T3 Code con proveedores nativos en la nube para agentes de programación.",
    socialImageAlt:
      "CT3 Code: un fork no oficial de T3 Code con proveedores nativos en la nube para Claude Code, Codex, Antigravity, OpenCode, Grok Build y Muse Code.",
    homeLabel: "Inicio de CT3 Code",
    demo: "Demo",
    cloud: "Nube",
    docs: "Docs",
    releases: "Versiones",
    download: "Descargar",
    starsLabel: "Dale una estrella a CT3 Code en GitHub, {stars} estrellas",
    starOnGithub: "Estrella en GitHub",
    githubStars: "{stars} estrellas en GitHub",
    language: "Idioma",
    mitLicensed: "Licencia MIT",
    footerCredit: "CT3 Code · Fork no oficial de T3 Code por indkhan",
    footerDisclaimer:
      "CT3 Code es un fork comunitario no oficial creado por indkhan, sin afiliación ni respaldo de T3 Tools, Inc. Las versiones se publican en github.com/indkhan/ct3code/releases.",
    officialT3: "T3 Code oficial",
    iosApp: "App iOS (T3 Code)",
    androidApp: "App Android (T3 Code)",
    terms: "Términos",
    privacy: "Privacidad",
    security: "Seguridad",
  },
  home: {
    title: "CT3 Code | Agentes locales y en la nube en un solo panel",
    description:
      "CT3 Code es un fork comunitario no oficial de T3 Code por indkhan con proveedores nativos de Claude Code Cloud, Codex Cloud y Antigravity Cloud.",
    forkBadge: "Fork no oficial de T3 Code · por indkhan",
    heroTitle: ["Agentes locales", "y en la nube,", "un solo lugar."],
    heroSub:
      "Un fork no oficial de T3 Code con proveedores nativos en la nube. Orquesta Claude Code, Codex y Antigravity en local o en la nube, sin saltar entre aplicaciones web.",
    downloadForMac: "Descargar para macOS",
    downloadForWindows: "Descargar para Windows",
    downloadForLinux: "Descargar para Linux",
    downloadForIos: "Descargar para iOS",
    downloadForAndroid: "Descargar para Android",
    watchDemo: "Ver demo de 50s",
    demoTitle: "CT3 Code · Recorrido local y nube",
    demoPlay: "Reproducir",
    demoPause: "Pausar",
    demoFullscreen: "Pantalla completa",
    demoChapters: [
      { label: "Un solo chat", detail: "Tres pestañas en la nube → un espacio" },
      { label: "Empieza en la nube", detail: "Elige Nube y ejecuta en Codex Cloud" },
      { label: "Mueve cuando quieras", detail: "Portátil → nube → traer de vuelta" },
      { label: "4 agentes a la vez", detail: "1 local + 3 agentes en la nube" },
    ],
    sourceLink: "Sí, realmente robamos el código (legalmente)",
    mobileLine:
      "Funciona con la app móvil oficial de T3 Code ({ios} · {android}): se conecta directamente a tu servidor CT3 Code.",
    upstreamLine: "Fork no oficial de {upstream} ({repo}) · Sin afiliación con T3 Tools, Inc.",
    screenshotAlt:
      "CT3 Code ejecutando agentes locales y en la nube de Claude, Codex, Muse y Antigravity en un mismo espacio",
    forkEyebrow: "Fork no oficial de T3 Code · por indkhan",
    forkTitle: "Sí, realmente robamos el código (legalmente).",
    forkBody:
      'El sitio web de T3 Code nos dijo literalmente "Roba nuestro código (legalmente)" y "Si algo no te gusta, haz un fork." ¡Así que lo hicimos! Muchas gracias al equipo de T3 Code (pingdotgg/t3code) por mantenerlo open source y dejarnos añadir proveedores nativos en la nube que funcionan de verdad.',
    forkNote:
      "CT3 Code es un fork comunitario independiente de indkhan, no afiliado ni respaldado por T3 Tools, Inc. ¿Buscas el proyecto oficial? Visita {upstream}.",
    cloudEyebrow: "Proveedores nativos en la nube",
    cloudTitle: "Ejecuta en local. Envía a la nube en un clic.",
    cloudBody:
      "Llama a agentes en la nube directamente desde la app de escritorio o web de CT3 Code, sin abrir pestañas aparte para Claude Code Cloud, Codex Cloud o Antigravity Cloud. Cambia de modo por hilo, recibe respuestas en vivo, trae los cambios a local y abre un PR.",
    cloudPoints: [
      "Cambio Local + Nube en el mismo compositor de hilos",
      "Move to Cloud para delegar tareas largas",
      "Respuestas y progreso en tiempo real dentro de CT3 Code",
      "Bring Back para traer diffs a local o abrir PR directo",
    ],
    cloudVisualLabel:
      "Ilustración de proveedores nativos en la nube en CT3 Code: Claude Code Cloud, Codex Cloud y Antigravity Cloud con cambio local/nube, Move to Cloud, streaming en vivo, Bring Back y Open PR.",
    cloudModeLocal: "Local",
    cloudModeCloud: "Nube",
    cloudTabParallel: "4 agentes",
    cloudTabMove: "Mover ⇄ Volver",
    cloudTabStart: "Inicio nube",
    cloudStatusStreaming: "Transmitiendo respuesta · sandbox en la nube",
    cloudStatusRunning: "Ejecutando pruebas · PR listo",
    cloudStatusConnected: "Conectado · Inicio con Google",
    cloudActionMove: "Move to Cloud",
    cloudActionStream: "Streaming en vivo",
    cloudActionBringBack: "Bring Back",
    cloudActionOpenPr: "Abrir PR",
    endorsementsTitle: "Basado en T3 Code, usado por más de {users} devs",
    endorsementsSub:
      "CT3 Code hereda la base de código abierto que los desarrolladores ya adoran y añade proveedores nativos en la nube.",
    endorsementsLabel: "Reacciones de desarrolladores al proyecto original T3 Code",
    readPost: "Leer la publicación de {handle} en X",
    harnessTitle: "Trae tu propia suscripción, local o en la nube",
    harnessBody:
      "CT3 Code no revende tokens. Conecta Claude Code, Codex, Antigravity, OpenCode, Grok Build o Muse Code con las cuentas que ya tienes, tanto en local como en la nube.",
    googleSignIn: "Inicio de sesión con Google",
    localAndCloud: "Local + Nube",
    harnessPoints: [
      "Sin reventa de claves ni sobrecargos.",
      "Cambia modelos locales o en la nube en medio del hilo.",
      "Sesiones nativas en la nube con streaming en vivo.",
    ],
    gitVisualLabel:
      "Ilustración del flujo de Git en CT3 Code: revisar un diff, hacer commit y push de los cambios y abrir un pull request.",
    prReady: "Listo",
    prCommits: "3 commits",
    viewDiff: "Ver diff",
    openPullRequest: "Abrir pull request",
    commitPush: "Commit y push",
    gitTitle: "Un botón para hacer commit, push y abrir un PR.",
    gitBody:
      "Cada hilo local o en la nube escribe en su propia rama. Revisa diffs inline, usa Bring Back con cambios de la nube y abre el PR en GitHub con título y descripción generados.",
    gitPoints: [
      "Títulos y descripciones de PR generados automáticamente",
      "Revisa el diff en la app antes de hacer push",
      "Trae cambios de la nube con Bring Back o abre PR directo",
      "Funciona con tu autenticación de GitHub actual",
    ],
    openTitle: "Hicimos fork de T3 Code. Haz fork de CT3 Code también.",
    openPoints: [
      { lead: "Cambia la interfaz.", rest: "Rediseña cada pantalla a tu gusto." },
      {
        lead: "Añade un agente local o en la nube.",
        rest: "Integra tus propias herramientas, modelos y flujos.",
      },
      { lead: "Publica tu propia versión.", rest: "Alójala tú mismo o distribuye tu propio fork." },
    ],
    stars: "{stars} estrellas",
    forkOnGithub: "Hacer fork de CT3 Code en GitHub",
    browseSource: "Ver el código",
    upstreamSource: "Proyecto original pingdotgg/t3code",
    ctaTitle: "Velocidad local. Escala en la nube. Un solo espacio.",
    ctaSub:
      "CT3 Code es un fork no oficial, gratuito y con licencia MIT de T3 Code con proveedores nativos en la nube. Instálalo, conecta tus cuentas y ponte a construir.",
    otherPlatforms: "Otras plataformas",
  },
  download: {
    title: "Descarga CT3 Code para macOS, Windows y Linux | CT3 Code",
    description:
      "Descarga CT3 Code (fork no oficial de T3 Code por indkhan) para macOS, Windows o Linux desde github.com/indkhan/ct3code/releases.",
    breadcrumb: "Descargar",
    heading: "Descargar CT3 Code",
    forkNotice:
      "Fork comunitario no oficial por indkhan, sin afiliación con T3 Tools, Inc. Todas las versiones de CT3 Code se alojan en {releases}. ¿Buscas T3 Code oficial? Visita {upstream}.",
    channelLabel: "Canal de versiones",
    stable: "Estable",
    nightly: "Nightly",
    intelNote: "¿Tienes un Mac con Intel? {link}.",
    intelLink: "Descarga la versión x64",
    linuxNote:
      "Para actualizar desde la aplicación, instala el paquete .deb o ejecuta la AppImage directamente. Las copias extraídas no pueden actualizarse solas.",
    mobile: "Móvil (app T3 Code)",
    mobileNote:
      "La app móvil oficial de T3 Code en iOS y Android se conecta directamente a tu servidor CT3 Code sin complicaciones:",
    iphoneIpad: "iPhone y iPad",
    terminal: "Terminal",
    tryOnce: "O compila y ejecuta CT3 Code desde el código fuente:",
    allBuilds: "Todas las compilaciones de CT3 Code están en la {link}",
    releasesPage: "página de versiones de indkhan/ct3code en GitHub",
    builtAgo: "Compilada {age}",
    releasesFallback: "Ver versiones en GitHub",
    copyCommand: "Copiar",
    copiedCommand: "Copiado",
  },
};
