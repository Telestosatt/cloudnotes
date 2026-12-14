# Contributing

Thanks for your interest in CloudNotes. Bug reports and ideas are welcome. Pull requests are not accepted (this is a spare-time project), but you are free to fork it.

## Reporting a bug or asking for a feature

Open an issue and choose the matching template. For a bug, please say how you run the app (Cloudflare or Docker), which browser and device you use, and the steps that lead to the problem. Do not paste passwords, tokens or private notes. Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Setting up for development

You need Node.js 22 or newer.

```
npm install
cp .dev.vars.example .dev.vars    # then edit it
npm run dev                       # starts the Worker locally
```

The Docker version can be run locally with `docker compose up --build` after copying `.env.example` to `.env`; see [docs/DOCKER.md](docs/DOCKER.md).

## Checks to run before sending a change

```
npm run typecheck                 # client, Worker and Docker configs
node scripts/run-tests.mjs        # unit and app tests (about two minutes)
npx vite build
```

For changes to the editor or anything that depends on a real browser, also run `node scripts/run-browser-check.mjs` (about 10 minutes; needs Playwright with Chromium). The same typecheck, tests and build run automatically on every pull request.

## Guidelines

- **Small commits:** one clear change per commit, with a message that says what and why.
- **Tests with behaviour:** a new behaviour or a fixed bug comes with a test that fails without the change.
- **Docs in the same change:** [docs/FEATURES.md](docs/FEATURES.md) describes every feature and setting; update it together with the feature. Keep documentation plain and free of personal details such as private hostnames.
- **Keep it simple:** small changes that fix a real problem are preferred over large ones.
- **Both versions:** the Cloudflare and Docker versions share one code base. A change should work in both.

## Licence

By contributing you agree that your contribution is licensed under the project's licence, the MIT licence (see [LICENSE](LICENSE)).
