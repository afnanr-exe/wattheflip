// The list of pages for search engines. New pages are added by themselves.
import type { APIRoute } from "astro";
import tracker from "../../data/tracker/latest.json";
import mix from "../../data/tracker/mix.json";
import bestHour from "../../data/besthour/latest.json";
import forecast from "../../data/forecaster/latest.json";

const paths = Object.keys(import.meta.glob("./**/index.astro")).map((f) => f.slice(1).replace("index.astro", "")).sort();
// "Last changed" is only given for pages whose numbers come from these data files.
const changed: Record<string, string> = {
  "/": mix.generated_utc,
  "/tracker/": tracker.generated_utc,
  "/best-hour/": bestHour.generated_utc,
  "/forecast/": forecast.generated_utc,
};

export const GET: APIRoute = ({ site }) => {
  const urls = paths.map((p) => {
    const lastmod = changed[p] ? `<lastmod>${changed[p]}</lastmod>` : "";
    return `  <url><loc>${new URL(p, site).href}</loc>${lastmod}</url>`;
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml" } });
};
