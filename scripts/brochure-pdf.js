// Prints the brochure page to PDF with headless Chrome.
// As an Astro integration: the dev server serves it at <base>brochure.pdf and the build writes dist/brochure.pdf.
// Run directly (pnpm brochure): reprints dist/brochure.pdf from an existing build.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

// CHROME_PATH, then Chrome/Chromium on PATH, then the newest Chrome downloaded by puppeteer
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const bin of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      return execFileSync("which", [bin]).toString().trim();
    } catch {}
  }
  const cache = join(homedir(), ".cache/puppeteer/chrome");
  if (existsSync(cache)) {
    const latest = readdirSync(cache).sort().at(-1);
    const bin = latest && join(cache, latest, "chrome-linux64/chrome");
    if (bin && existsSync(bin)) return bin;
  }
  throw new Error("Chrome not found. Set CHROME_PATH to a Chrome or Chromium binary.");
}

// Renders the brochure page at url and returns the PDF bytes
export async function printBrochure(url, log = console) {
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    // Software WebGL so the maps render without a GPU
    args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (err) => log.error(`brochure: ${err.message}`));
    await page.setViewport({ width: 1056, height: 816 });
    await page.goto(url, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => window.mapsReady, { timeout: 60000 });
    await page.evaluate(() => window.mapsReady);
    await page.evaluate(() => document.fonts.ready);

    // Warns about panels whose content is cut off
    const overflows = await page.evaluate(() =>
      [...document.querySelectorAll(".panel")]
        .map((p, i) => ({ i, over: p.scrollHeight - p.clientHeight, text: p.textContent.trim().slice(0, 40) }))
        .filter((p) => p.over > 1),
    );
    for (const o of overflows) log.warn(`Panel ${o.i + 1} overflows by ${o.over}px: "${o.text}..."`);

    return await page.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    await browser.close();
  }
}

// Serves the built site with astro preview and writes dist/brochure.pdf
async function printBuild(base, log = console) {
  const { preview } = await import("astro");
  const server = await preview({ root: resolve("."), logLevel: "warn", server: { port: 4399 } });
  try {
    const out = resolve("dist/brochure.pdf");
    writeFileSync(out, await printBrochure(`http://localhost:${server.port}${base}brochure/`, log));
    log.info(`Wrote ${out}`);
  } finally {
    await server.stop();
  }
}

export default function brochurePdf() {
  let base = "/";
  return {
    name: "brochure-pdf",
    hooks: {
      "astro:config:done": ({ config }) => {
        base = config.base.replace(/\/?$/, "/");
      },
      "astro:server:setup": ({ server, logger }) => {
        server.middlewares.use(async (req, res, next) => {
          if ((req.originalUrl ?? req.url)?.split("?")[0] !== `${base}brochure.pdf`) return next();
          try {
            const { port } = server.httpServer.address();
            const pdf = await printBrochure(`http://localhost:${port}${base}brochure/`, logger);
            res.setHeader("Content-Type", "application/pdf");
            res.end(Buffer.from(pdf));
          } catch (err) {
            logger.error(err.message);
            res.statusCode = 500;
            res.end(`Brochure PDF failed: ${err.message}`);
          }
        });
      },
      "astro:build:done": ({ logger }) => printBuild(base, logger),
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await printBuild((process.env.BASE_URL ?? "/gtfs-generator/").replace(/\/?$/, "/"));
}
