import { defineConfig } from "astro/config";
import brochurePdf from "./scripts/brochure-pdf.js";

export default defineConfig({
  site: "https://columbia-county-ny-transit.github.io",
  base: "/gtfs-generator",
  trailingSlash: "ignore",
  // Keeps the spaces between text and inline links that are split across lines
  compressHTML: false,
  integrations: [brochurePdf()],
});
