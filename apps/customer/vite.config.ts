import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build as esbuild } from 'esbuild'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { LEGAL_KINDS, renderLegalPage } from './legal/legalPages.ts'
import { renderPricingPage } from './legal/pricingPage.ts'
import { renderHomePage } from './legal/homePage.ts'
import { renderAboutPage } from './legal/aboutPage.ts'
import { renderCheckNumberPage } from './legal/checkNumberPage.ts'
import { makeShell, shellPages } from './legal/appShells.ts'

/**
 * Social crawlers need absolute URLs in the share tags, so index.html uses
 * __SITE_URL__, filled from VITE_SITE_URL (default: the Pages domain).
 */
function siteUrl(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), '')
  const url = (env.VITE_SITE_URL || 'https://profjeroconnect.pages.dev').replace(/\/+$/, '')
  return {
    name: 'site-url',
    // 'pre' so the URL is absolute before Vite rewrites asset paths in dev.
    transformIndexHtml: { order: 'pre', handler: (html) => html.replaceAll('__SITE_URL__', url) },
  }
}

/**
 * Every build gets a version id. It is compiled into the app and written
 * to /version.json (never cached), so an open tab can notice a newer
 * deploy and offer to update. The newest entry of release-notes.json
 * becomes the "What's new" list.
 */
function appVersion(): { plugin: Plugin; version: string } {
  const version = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
  let notes: string[] = []
  try {
    const all = JSON.parse(readFileSync(new URL('./release-notes.json', import.meta.url), 'utf8')) as Array<{ items: string[] }>
    notes = all[0]?.items ?? []
  } catch {
    /* no notes */
  }
  return {
    version,
    plugin: {
      name: 'app-version',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version, notes }) })
      },
    },
  }
}

/**
 * /terms and /privacy as real HTML files (readable without JavaScript and
 * by search engines). Cloudflare Pages serves terms.html at /terms. The dev
 * server answers the same paths so links work locally.
 */
function legalPages(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), '')
  const opts = {
    apiUrl: env.VITE_API_URL ?? '',
    siteUrl: (env.VITE_SITE_URL || 'https://profjeroconnect.pages.dev').replace(/\/+$/, ''),
  }
  const publicApi = (env.VITE_PUBLIC_API_URL || `${opts.siteUrl}/api`).replace(/\/+$/, '')
  let outDir = 'dist'
  return {
    name: 'legal-pages',
    async generateBundle() {
      if (this.meta.watchMode) return
      for (const kind of LEGAL_KINDS) {
        this.emitFile({ type: 'asset', fileName: `${kind}.html`, source: renderLegalPage(kind, opts) })
      }
      this.emitFile({ type: 'asset', fileName: 'pricing.html', source: renderPricingPage(opts) })
      this.emitFile({ type: 'asset', fileName: 'about.html', source: renderAboutPage(opts) })
      this.emitFile({ type: 'asset', fileName: 'check-number.html', source: renderCheckNumberPage(opts) })
      // Served at / by the Pages worker (home.html would otherwise be /home).
      this.emitFile({ type: 'asset', fileName: 'home.html', source: renderHomePage({ ...opts, publicApiUrl: publicApi }) })
      // The home page's small script (tabs, quick buy, calculator), shared pricing maths included.
      this.emitFile({ type: 'asset', fileName: 'home.js', source: await buildHomeScript(true) })
      // Seasonal decorations, loaded by the public pages only while a theme shows.
      this.emitFile({ type: 'asset', fileName: 'season.js', source: await buildHomeScript(true, './legal/seasonClient.ts') })
      // Pages worker (API proxy, server-filled legal and pricing pages), bundled into one file.
      const out = await esbuild({
        entryPoints: [fileURLToPath(new URL('./pages-worker/_worker.js', import.meta.url))],
        bundle: true,
        format: 'esm',
        target: 'es2022',
        platform: 'neutral',
        write: false,
        legalComments: 'none',
      })
      this.emitFile({ type: 'asset', fileName: '_worker.js', source: out.outputFiles[0].text })
    },
    configResolved(config) {
      outDir = config.build.outDir
    },
    // App routes that are public (/data, /developers, /login, /signup) get
    // their own copy of the built index.html with real content and tags.
    writeBundle() {
      if (this.meta.watchMode) return
      const index = readFileSync(join(outDir, 'index.html'), 'utf8')
      for (const page of shellPages(publicApi)) {
        writeFileSync(join(outDir, page.file), makeShell(index, page, opts.siteUrl))
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0].replace(/\.html$/, '').replace(/\/+$/, '')
        const kind = LEGAL_KINDS.find((k: string) => path === `/${k}`)
        const home = path === '' && !(req.url ?? '').includes('?app')
        if (path === '/home.js' || path === '/season.js') {
          buildHomeScript(false, path === '/season.js' ? './legal/seasonClient.ts' : './legal/homeClient.ts').then((js) => {
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            res.end(js)
          }, next)
          return
        }
        if (path === '/about' || path === '/check-number') {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(path === '/about' ? renderAboutPage(opts) : renderCheckNumberPage(opts))
          return
        }
        if (!kind && path !== '/pricing' && !home) return next()
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(kind ? renderLegalPage(kind, opts) : home ? renderHomePage({ ...opts, publicApiUrl: publicApi }) : renderPricingPage(opts))
      })
    },
  }
}

/** Bundles legal/homeClient.ts (and the shared pricing code it imports) into one small file. */
async function buildHomeScript(minify: boolean, entry = './legal/homeClient.ts'): Promise<string> {
  const out = await esbuild({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    format: 'iife',
    target: 'es2019',
    minify,
    write: false,
    legalComments: 'none',
  })
  return out.outputFiles[0].text
}

// https://vite.dev/config/
/**
 * Cloudflare builds must never ship a local API address (it would show in
 * the API docs and break the app). Fails the build instead.
 */
function noLocalhostOnCloudflare(mode: string) {
  if (!process.env.CF_PAGES) return
  const env = loadEnv(mode, process.cwd(), '')
  for (const key of ['VITE_API_URL', 'VITE_PUBLIC_API_URL', 'VITE_SITE_URL']) {
    if (/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(env[key] ?? '')) {
      throw new Error(`${key} points at a local address (${env[key]}). Set the real address in the Pages project settings.`)
    }
  }
}

export default defineConfig(({ mode }) => {
  noLocalhostOnCloudflare(mode)
  const v = appVersion()
  return {
  plugins: [react(), siteUrl(mode), v.plugin, legalPages(mode)],
  define: { __APP_VERSION__: JSON.stringify(mode === 'development' ? 'dev' : v.version) },
  // Discover every page's dependencies at start-up, so the dev server
  // doesn't reload the page the first time a new screen is opened.
  optimizeDeps: { entries: ['index.html', 'src/**/*.tsx'] },
}
})
