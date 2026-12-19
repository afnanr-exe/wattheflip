import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://wattheflip.ca",
  trailingSlash: "ignore",
  build: { format: "directory" },
});
