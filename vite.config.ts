import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./src/index.html', import.meta.url));
const template = () => readFileSync(new URL('./src/index.html.in', import.meta.url), 'utf8');

// Keep production assets relative so the app also works under a URL subdirectory.
export default defineConfig({
  root: 'src',
  base: './',
  build: {
    outDir: '../dist', emptyOutDir: true,
    // The Cage's code (src/cage-client.ts) is fetched when a Cage first asks for its grid, not as the page opens
    // (docs/cage-in-esper.md, stage 1c), by its import alone, with no preload link beside it: a fetch that fails
    // (Esper updated since the page opened) is then only that import's failure, which the page says as the Cage's
    // (src/cage-fetch.ts), and not a file the page could not start with (src/index.html.in, which hears a link's).
    modulePreload: { resolveDependencies: (file, deps) => /(^|\/)cage-client-[^/]*\.js$/.test(file) ? [] : deps },
  },
  // Keep the development template out of HTML preview discovery. Vite serves
  // it virtually; every actual .html file is a compiled, runnable application.
  plugins: [{
    name: 'development-html',
    resolveId(id) { if (id === entry) return entry; },
    load(id) { if (id === entry) return template(); },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = request.url?.split('?')[0];
        if (pathname !== '/' && pathname !== '/index.html') return next();
        try {
          const html = await server.transformIndexHtml(request.url!, template());
          response.setHeader('Content-Type', 'text/html');
          response.end(html);
        } catch (error) { next(error); }
      });
    },
  }],
});
