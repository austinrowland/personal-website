# austinrowland.com

The personal site of Austin Rowland: [austinrowland.com](https://austinrowland.com).

Every page has two views. **Human** is the designed site. **Agent** swaps the page for its Markdown twin, built for AI agents and readers who want plain text. Use the switch at the bottom of any page, or add `?view=agent` to a URL.

## Pages

| Page | What it is |
| --- | --- |
| [Home](https://austinrowland.com) | Intro over a background of drifting pixel strokes and koi |
| [Story](https://austinrowland.com/story/) | Chapters with WebGL plaster reliefs that rise and sink as you scroll |
| [Work](https://austinrowland.com/work/) | Experience, ventures, projects and talks over a circuit board with light jolts |
| [Memories](https://austinrowland.com/memories/) | A 3D Polaroid camera that prints photos, each with a story on the back |
| [Writing](https://austinrowland.com/writing/) | Essays and posts |
| [Contact](https://austinrowland.com/contact/) | Ways to reach out |

## Built for agents

- **Markdown twins:** every page has a `.md` version (`/work.md`, `/writing/<post>.md`), compiled from the built HTML so it always matches what the page shows.
- **llms.txt:** [`/llms.txt`](https://austinrowland.com/llms.txt) indexes every page, and [`/llms-full.txt`](https://austinrowland.com/llms-full.txt) holds the whole site in one file.
- **Content negotiation:** requests with `Accept: text/markdown` get Markdown, with `Link` headers pointing to llms.txt, the Markdown twin and the sitemap.
- **Structured data:** schema.org JSON-LD, a sitemap, RSS and Content Signals in `robots.txt`.

Details are in [`docs/agent-readiness.md`](docs/agent-readiness.md).

## Stack

[Astro](https://astro.build), TypeScript, Tailwind CSS, MDX and [Three.js](https://threejs.org), served by a [Cloudflare Worker](https://developers.cloudflare.com/workers/).

```
src/pages/          page routes
src/components/     UI components, including the Human/Agent switch
src/lib/            WebGL and canvas effects, Markdown compiler, structured data
src/data/           page content (Story chapters, Work roles, Memories)
src/content/        writing
src/integrations/   build step that writes the Markdown twins and llms.txt
worker/             Cloudflare Worker: redirects, Markdown negotiation, agent headers
scripts/            local server and the shared agent HTTP logic
test/               end-to-end checks against the built site
```

## Development

Requires Node 24.

```sh
npm ci
npm run dev      # dev server
npm run build    # build to dist/
npm run serve    # serve dist/ with the same agent behavior as production
npm run check    # Astro, TypeScript and Worker type checks
npm test         # checks the built site: pages, Markdown twins and agent headers
```

Run `npm run build` before `npm test`. The tests fail if any visible text, image alt text, Work role or Memory is missing from a page's Markdown twin.

## Deploys

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) deploys from three kinds of branches:

- **Pull requests:** each branch gets a preview URL.
- **Staging:** every merge to `main` moves the `staging` branch to it.
- **Production:** the `deploy-prod` action moves `production` to `main`, which deploys austinrowland.com.

CI runs the checks, build, tests and a Wrangler dry run on every PR.

## Rights

This repository has no license. The code is public to read, and the photos, writing and other personal content belong to Austin Rowland and may not be reused.
