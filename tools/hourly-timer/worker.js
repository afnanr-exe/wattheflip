// Hourly timer for wattheflip.ca. Runs on Cloudflare Workers (free plan).
// GitHub's own schedule often runs hours late, so this presses "Run workflow" on time.
// It holds one secret, GH_TOKEN, which can only start workflows in this one repo.
const REPO = "afnanr-exe/wattheflip";
const WORKFLOW = "site.yml";

export default {
  async scheduled(_event, env) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "wattheflip-timer",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    // Throwing marks the run as failed in Cloudflare's log, so a dead key is easy to spot.
    if (!res.ok) throw new Error(`GitHub said ${res.status}: ${await res.text()}`);
  },
};
