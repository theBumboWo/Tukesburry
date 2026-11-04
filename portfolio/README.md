# MIT portfolio

`build-portfolio.mjs` builds the portfolio **through the MCP interface**, the same way an external agent
would. It creates the project, builds the world, choreographs cameras, authors the website, renders and
inspects frames, then saves, exports and browser-tests the result. All content comes from
`content.json`.

```powershell
npm run build
npm run portfolio                 # → projects/portfolio (an existing one is moved to a .bak-<time> folder)
node dist/cli.mjs serve projects/portfolio   # open http://127.0.0.1:7777/ to keep editing by hand
```

Review images (section renders, intro contact sheet, page captures, export test shots) are written to
`.tk-cache/portfolio/`. The deployable site is in `projects/portfolio/build/`.

## The concept: "Trajectory"

The site does not use a fixed metaphor for each project. One structural idea carries the narrative: **a
single line of light that you follow**. The story is told in chronological order:

1. **Intro (7 s, skippable, skipped automatically under reduced motion):** darkness, then one point of light
   (the first question), then the line starts to draw while your name appears in 3D type. The camera
   pulls back into the opening frame.
2. **Introduction:** your name, the one-sentence question you keep returning to, two buttons that go straight to the work.
3. **Questions:** your research interests as an ordered list. The line begins to extend.
4. **One station per project:** scrolling flies the camera along the line. The line draws itself up to
   each station, the station's artifact lights up, and a panel gives the problem, key numbers and a
   button to the full project. The 3D object is also a labelled, keyboard-accessible hotspot.
5. **Process:** the camera rises to show the whole line at once: the trajectory read as one shape, with a timeline.
6. **Next:** the end of the line, where you describe what you want to do at MIT.
7. **Index & contact:** every project linked directly, evidence links and contact.

Each project has its own **document-mode page** with its own scene (accent colour, lighting and a slowly
orbiting close-up of its artifact). The page holds the long-form write-up: Overview, Problem, Approach,
How it works, Results (with gallery), What I learned, Source & evidence, and a link to the next project.
There is also an **Explore** page where visitors orbit freely and click stations.

Usability for a 10-second visitor: the name and the "See the work" button are in the first frame. The nav,
Index dialog and footer link every page. *Text view* turns off 3D. Without JS or WebGL, the same content
is static HTML.

## What you need to supply

The engine and structure are complete. **The content is placeholder text in `[brackets]`.** I do not
know your projects, and inventing them would undermine an admissions portfolio. Edit `content.json`:

- `person`, `interests`, `process`, `next`, `timeline`, `evidence`: your words and links.
- `projects[]`: as many as you like. Each one becomes a station and a page. For each project:
  - `images`: files in `portfolio/` (e.g. `{ "file": "media/robot.jpg", "alt": "…", "caption": "…" }`), shown in the Results gallery.
  - `model`: optional `.glb` that replaces the abstract artifact (keep it under ~100k triangles; compress with `gltfpack -cc`).
  - `accent`: the project's colour.
- `site.siteUrl`: your public URL once you deploy.

Then run `npm run portfolio` again and review `.tk-cache/portfolio/`. Validation warnings about
placeholder links disappear when real URLs are filled in.

If the narrative should change once the real projects are known (for example, a branching line for
parallel threads of work, or a different scene per project), that is a change to `build-portfolio.mjs`.
An agent connected over MCP can also make it interactively.
