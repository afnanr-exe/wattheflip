# Hourly timer

A free Cloudflare timer that starts the "Update data and deploy site" workflow every hour, at 22 minutes past. IESO's hourly file usually lands around 17 to 19 minutes past.

GitHub's own schedule in `site.yml` stays on as a backup.

## Setup (about 10 minutes, CAD 0)

**1. Make a GitHub key that can only start this repo's workflows**
1. Open <https://github.com/settings/personal-access-tokens/new>.
2. Name: `wattheflip timer`. Expiration: the longest you are comfortable with. Put a reminder in your calendar, because the timer stops when the key expires.
3. Repository access: **Only select repositories**, then pick `wattheflip`.
4. Permissions, Repository permissions: set **Actions** to **Read and write**. Leave the rest alone.
5. Generate it and copy it. Don't paste it in a chat, a file or an issue.

**2. Make the timer**
1. Sign up or sign in at <https://dash.cloudflare.com>. The free plan is enough.
2. Go to Workers, create a new Worker, name it `wattheflip-timer`, and deploy the starter code.
3. Open its code editor, replace everything with [`worker.js`](worker.js), and deploy.
4. In the Worker's settings, add a **secret** named `GH_TOKEN` and paste the key as its value.
5. In the same settings, add a **Cron Trigger** with this schedule: `22 * * * *`

**3. Check it**

After the next :22, the [Actions page](https://github.com/afnanr-exe/wattheflip/actions/workflows/site.yml) should show a run marked "workflow_dispatch". If it doesn't, the Worker's log says why. `401` means the key is wrong or expired. `403` or `404` means it is missing the Actions permission or the repo.
