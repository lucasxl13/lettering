const CACHE_NAME = "lettering-shell-v25";
const APP_SHELL = [
    "./", "./index.html", "./manifest.webmanifest",
    "./style/index.css", "./style/access.css", "./style/menu.css", "./style/credits.css", "./style/modes.css",
    "./style/classic.css", "./style/flashcards.css", "./style/versus.css", "./style/tour-guide.css",
    "./script/main.js?v=2", "./script/systems/router.js?v=2",
    "./script/systems/loading.js", "./script/systems/tour-guide.js",
    "./script/screens/credits.js", "./script/systems/poster-theme.js",
    "./script/systems/credits-layout.js",
    "./script/systems/credits-aircraft.js", "./style/credits-aircraft.css", "./assets/team/bianca-aircraft-sprite.png",
    "./script/systems/credits-lamp.js", "./style/credits-lamp.css",
    "./script/systems/credits-details.js", "./style/credits-details.css",
    "./script/systems/credits-wheel.js", "./style/credits-wheel.css",
    "./assets/languages/pt-BR.json", "./assets/languages/en-US.json", "./assets/languages/es-ES.json",
    "./assets/team/claude-logo.svg", "./assets/team/openai-logo.svg", "./assets/team/lucas.png",
    "./assets/team/lettering-credits-landscape.png", "./assets/team/lettering-credits-portrait.png",
    "./assets/fonts/Square.ttf",
    "./assets/icons/lettering-192.png", "./assets/icons/lettering-512.png"
];

self.addEventListener("install", event => {
    // cache: "reload" ignora o cache HTTP do navegador; sem isso a versão nova seria montada com arquivos velhos.
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(
        APP_SHELL.map(url => new Request(url, { cache: "reload" }))
    )));
    self.skipWaiting();
});

self.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    )).then(() => self.clients.claim()));
});

// Em desenvolvimento (localhost) nada é interceptado: o cache serviria código
// antigo depois de cada edição. O app continua instalável, só não fica offline.
const IS_LOCAL_DEVELOPMENT = ["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname);

self.addEventListener("fetch", event => {
    if (IS_LOCAL_DEVELOPMENT) return;
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/api/")) return;
    // Audio is fetched in byte ranges (206 Partial Content), which the Cache API rejects.
    if (request.headers.has("range")) return;

    if (request.mode === "navigate") {
        event.respondWith(fetch(request, { cache: "no-cache" }).then(response => {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
            return response;
        }).catch(() => caches.match("./index.html")));
        return;
    }

    // Código e textos (JS, CSS, JSON): rede primeiro, cache só offline. Servir esses
    // arquivos do cache misturava versões depois de um deploy (main.js novo com
    // language.js velho) e o site quebrava até alguém limpar os dados do navegador.
    if (/\.(?:js|mjs|css|json|webmanifest)$/.test(url.pathname)) {
        event.respondWith(fetch(request, { cache: "no-cache" }).then(response => {
            if (response.status === 200) {
                const copy = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
            }
            return response;
        }).catch(() => caches.match(request)));
        return;
    }

    // Imagens, fontes e áudio: cache primeiro, atualizando em segundo plano.
    event.respondWith(caches.match(request).then(cached => {
        // "no-cache" revalida com o servidor; sem isso a atualização em segundo plano podia
        // receber do cache HTTP a mesma versão antiga e nunca trocar o arquivo.
        const network = fetch(request, { cache: "no-cache" }).then(response => {
            if (response.status === 200) {
                const copy = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
            }
            return response;
        }).catch(() => cached);
        return cached || network;
    }));
});
