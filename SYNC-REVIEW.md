# How things reach the box: review (2026-12-15)

**Goal:** every change reaches the box through a push to main (code) or the Studio (everything else), with no
hand steps. This lists every kind of thing the box needs, how it gets there today, and what would close the gaps.
It ends with the decisions that are yours.

## First: a risk to check now

**The box's YouTube sign-in may expire on 18-12.** `~/.autoamb/youtube-token.json` was made on 11-12. If the
Google Cloud app's consent screen is still in **Testing**, Google ends its sign-ins after 7 days. After that:

- new broadcasts can't be made;
- `apply`, `state` and the Studio's YouTube controls fail;
- the heartbeat's YouTube check fails (it doesn't stop the pings);
- a stream restart may not get its broadcast.

**Fix:** in Google Cloud, open the OAuth consent screen and set the app to **In production**. For an app used only
by you, that needs no review. Then sign in again (`npm run youtube-auth`, copy the token to the box). If it's
already In production, nothing to do.

## Today, kind by kind

| What | Where it lives | How it reaches the box | Hand steps today |
|---|---|---|---|
| **Engine code** | git, main | Push to main; the deploy pulls every 10 min and hands over only the streams it affects | None |
| **Dependencies** | package.json | With the code (`npm ci` when they change) | None |
| **Shared branding** (logo, version, bar timing, heading style) | git (`brand.js`, `assets/titles/`) | With the code | None |
| **Systemd units** (stream, deploy, egress, heartbeat) | git (`scripts/oracle/`) | The deploy updates units already installed | **A new unit is installed by hand, with sudo** (tonight's heartbeat) |
| **A project's config** (layers, director, stream.json, picture, fonts) | The project folder on the PC | Content release: the Studio's "Publish to the box" or `host-sync` from the command line; the deploy hands the project's streams over | None, once the Studio is used |
| **A project's audio** | Libraries on the PC | In the same content release, hard-linked, so it's sent once | None |
| **Starting, stopping, removing a stream** | The box (systemd) | The Studio's box card | None, once the Studio is used |
| **A stream that runs from git moving to its release** | n/a | n/a | **By hand** (Dead Space, 14-12). A one-off now: every live stream is on a release |
| **YouTube key and broadcast** | The box (`keys.json`, `broadcasts.json`) | The Studio's "Add to the box" (`youtube-broadcast ensure`) | None, once the Studio is used |
| **YouTube title, description, privacy** | stream.json (content) | The Studio's "Apply to YouTube" (`youtube-broadcast apply`) | **A release doesn't apply them**, so YouTube can lag behind stream.json |
| **YouTube sign-in** | `~/.autoamb/youtube-token.json` | Made on the PC (browser), copied to the box by hand | By hand, and see the risk above |
| **Monitoring secrets** (ntfy topic, Site24x7 key) | `~/.autoamb/` on the box | Put there by you | By hand, once (that's right for secrets) |
| **Site page** (HTML, CSS, JS) | git, `site/` | `npm run site`, then push the `site` branch; the portfolio's submodule pins it | **Build and push by hand**; the portfolio needs a submodule bump for page changes |
| **Site data** (cards, credits) | `data.json` on the `site` branch | The page fetches it fresh from GitHub | **Built and pushed by hand** |
| **Credits** | NZ: `credits.json` from the sourcing scripts. Dead Space: **written into `site-build.js`** (games, studios, composers, notice) | Into `data.json` at site build | Dead Space's are **content kept in code** |
| **Project text** (name, tagline, description, notice) | Spread out: the site's `SOUNDSCAPES` in code, YouTube text in stream.json | Site build; YouTube apply | **Two copies, by hand**; the agreed per-project fields would make one |
| **Screenshot** (portfolio card) | `screenshot.png` on main | Push | Retaken by hand |

## Gaps, and what would close them

1. **The Release button** (agreed). One press in the Studio, for the open project:
   1. check (audits, YouTube description lines, missing files);
   2. send the content release to the box (as Publish does);
   3. apply its YouTube text to its live broadcasts;
   4. rebuild the site's `data.json` from every project's credits and text, and push it to the `site` branch.

   Steps 2–4 can each fail on their own; the Studio shows each step's result, and a failed step can be retried
   without redoing the others.
2. **Per-project text and credits as content** (agreed): title, tagline, description and notice in the project,
   plus its credits. Dead Space's games and notice move out of `site-build.js` into the project. The site build then
   has no project knowledge left: it reads projects.
3. **New units installed by the deploy.** The deploy already updates installed units with `sudo -n install`. It
   could also install a new `autoamb-*` unit and enable its timer. That needs the same sudo rule widened, once, by
   you. After that, a push like tonight's heartbeat needs nothing on the box.
4. **Which projects the site shows.** Today, any project with credits, plus Dead Space. Proposal: a project
   setting, "Show on the site", so it's chosen in the Studio.
5. **The site page itself** stays a code change: a push to `site` and a portfolio submodule bump, rare once the data
   is separate. The Release button never touches it.
6. **Old copies on the box.** Dead Space now plays from its release, so `~/autoamb-library` (the old library releases)
   and `~/AutoAmb/projects/deadspace` aren't used by any stream. The release's audio is hard-linked, so deleting them
   frees little and is safe. Keep them until a few days of running are behind us, then remove them.
7. **Projects in the code repo.** `projects/deadspace` is still in git (HOSTING-SPEC §10 step 2 says projects leave
   the repo later). Nothing on the box needs it now, so this can happen whenever suits you.

## Decisions for you

1. **Release button scope:** all four steps in one press (send, YouTube, site), or the site on its own button?
   *Suggested: one press, each step shown, each retryable.*
2. **"Show on the site"** as a project setting? *Suggested: yes, off for new projects.*
3. **Widen the sudo rule** so the deploy installs new units? It's a one-line change to the sudoers file, which you'd
   run. *Suggested: yes, limited to `/etc/systemd/system/autoamb-*`.*
4. **When projects leave the code repo:** now, with the per-project fields, or later?
