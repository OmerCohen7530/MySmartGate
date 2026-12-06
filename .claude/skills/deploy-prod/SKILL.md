---
name: deploy-prod
description: Ship MySmartGate to production (https://my-smart-gate.vercel.app). Use after finishing changes to web/ that the user wants live, or when asked to deploy, ship, release or push updates to the live server. Runs the checks, applies pending Supabase migrations first, pushes main and confirms the Vercel production deployment is Ready.
---

# deploy-prod

Production: Vercel project `my-smart-gate` (team `omer-23d4`), https://my-smart-gate.vercel.app.
Vercel settings: Root Directory `web`, Next.js preset, Git integration with `OmerCohen7530/MySmartGate`,
so **every push to `main` deploys production**. The CLI link is `web/.vercel/project.json` (git-ignored).
Database: see the `supabase-migrate` skill.

## 1. Checks (stop on the first failure and fix it)

```bash
cd web
npx next typegen && npx tsc --noEmit
npm run lint
npm test
npm run build
```

If `firmware/` changed: `cd firmware && pio run` (`~/.platformio/penv/bin/pio` if `pio` is not on PATH).

## 2. Database first

Follow `supabase-migrate`: `supabase migration list --remote` must show no pending migration before
code goes live (a push to `main` is a production deploy). Pending ones: `supabase db push --remote --yes`,
then verify.

## 3. Commit and push

- Make sure no secrets are staged (`git diff --cached`; `.env*`, `.sim-nvs.json`, `supabase/.temp` are
  git-ignored). Commit with a clear message, then `git push origin main`.

## 4. Production deployment

The push triggers the deployment. Confirm it, newest first:

```bash
cd web
vercel ls my-smart-gate --environment production   # newest row = the push you just made (check Age)
vercel inspect <deployment-url> --wait             # blocks until Ready or Error
```

- Do not also run `vercel --prod` after a push: that would build the same commit twice. Use it only if
  no deployment for the pushed commit appears within ~2 minutes (Git integration broken).
- `Error` state: `vercel inspect <url> --logs`, fix, repeat from step 1.
- Not logged in: ask the user to run `vercel login` in their terminal and wait.

## 5. Smoke test the live site

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://my-smart-gate.vercel.app/login          # 200
curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" https://my-smart-gate.vercel.app/   # 307 -> /login
curl -s -o /dev/null -w "%{http_code}\n" https://my-smart-gate.vercel.app/manifest.json  # 200
curl -s -X POST https://my-smart-gate.vercel.app/api/device/pair -H 'content-type: application/json' \
  -d '{"pairing_code":"1"}'                                                                 # 400 invalid_code_format
```

Report the commit, the deployment URL and state, and the smoke-test results to the user.
