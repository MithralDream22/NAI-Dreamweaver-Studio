# NAI Dreamweaver Studio

A free, open-source studio for **NovelAI image generation** that runs in your browser. It talks to the NovelAI API directly with your own API key and brings everything from the [NovelAI Creative Studio](https://github.com/MithralDream22/NovelAiCreativeStudio) userscripts into one interface: a layered canvas with painting, inpaint masking, selections and a magic wand, editable text and shapes, perspective transforms, motion effects, layer groups, a Danbooru + e621 tag library, characters with interactions, and one-click Enhance.

> **Not affiliated with NovelAI / Anlatan.** You need a NovelAI subscription and a persistent API token. Generations cost what they cost on the NovelAI website (Opus "free" sizes stay free).

---

## Mission

NAI Dreamweaver Studio is free and open-source software, built on the work of others. This is how we see that.

### Not theft

Everything changed or written here goes back to the public under FOSS licenses, the same way it reached us. NAI Dreamweaver Studio is published under the most permissive license its components allow.

### Not plagiarism

Credit belongs to the people whose work this stands on. Every project NAI Dreamweaver Studio builds on is listed below with its authors, its license and, where one exists, a way to support it. We take no glory for ourselves.

### Why bother

FOSS has had an ergonomics problem for decades: the code underneath is solid, but the interfaces on top often don't respect the user's time or intelligence. Gardiner Bryant puts it well in [Hammers Without Handles](https://gardinerbryant.com/hammers-without-handles-linux-ux-sucks/). Free software can compete with the best proprietary apps once its interfaces are designed with purpose, instead of resembling the controls of a German WW1 nuclear submarine. NAI Dreamweaver Studio is that attempt for AI image generation and editing.

### Credits

| Project | Author(s) | License | Support / donate |
|---|---|---|---|
| [NAIWeaver](https://github.com/ststoryweaver/NAIWeaver) — reference for the NovelAI API: request builder, model capability table, Precise Reference processing, Interactions editor, Enhance "Max", the Opus V5 usage battery, furry mode, prompt styles, wildcards, character presets and the saved reference library | ststoryweaver and NAIWeaver contributors | MIT | [GitHub](https://github.com/ststoryweaver/NAIWeaver) (star / contribute) |
| [NovelAI Creative Studio](https://github.com/MithralDream22/NovelAiCreativeStudio) — Core, Brushworks, Layers, Text & Shapes, Recomposite, Motion & Impact FX, Character Chunks, Relocate Resolution Controls, Vibe Transfer two-column grid | MithralDream22 | GPL-3.0 | — |
| [TrueScribe](https://github.com/MithralDream22/TrueScribe) — the nine themes (gradients and star backdrop) | MithralDream22 | MIT | — |
| [Danbooru](https://danbooru.donmai.us) — tag list, aliases, tag-group wiki structure and tag wikis (fetched live) | Danbooru contributors | Wiki text CC BY-SA 4.0 | [Upgrade your account](https://danbooru.donmai.us/upgrade) |
| [e621](https://e621.net) — tag list, aliases, tag-group wiki structure and tag wikis (fetched live) | e621 contributors | e621 Terms of Service | [e621.net](https://e621.net) |
| [Electron](https://www.electronjs.org) and [electron-builder](https://www.electron.build) — the Linux desktop app | OpenJS Foundation and contributors; electron-builder contributors | MIT | [OpenJS Foundation](https://openjsf.org) |
| [Caveat](https://fonts.google.com/specimen/Caveat), [Merriweather](https://fonts.google.com/specimen/Merriweather), [Barlow](https://fonts.google.com/specimen/Barlow) (Text tool, loaded from Google Fonts) | Pablo Impallari; Sorkin Type; Jeremy Tribby | SIL OFL 1.1 | — |
| [NovelAI](https://novelai.net) — the image models this app drives | Anlatan | Proprietary service | [Subscribe](https://novelai.net) |

NAI Dreamweaver Studio's own source code is GPL-3.0, because it contains code ported from NovelAI Creative Studio (GPL-3.0). Parts derived from NAIWeaver keep their MIT notice in the source. The bundled tag-group data (`data/*_groups.json`) contains tag names and headings from the Danbooru and e621 wikis; the Danbooru part is CC BY-SA 4.0.

---

## Getting started

1. Open the app (see [Running it](#running-it)).
2. ⚙️ **Settings → NovelAI API key**: paste a persistent API token (NovelAI → Account Settings → *Get Persistent API Token*) and press **Check**. Your Anlas balance appears at the top left of the image view.
3. Write a prompt and press **✨ Generate** or **Ctrl+Enter**.

Everything stays in your browser: the key, history, stamps, chunks and settings. Nothing is sent anywhere except to NovelAI (generation) and, when you use the Tag Library, Danbooru / e621 (tag wikis).

## Running it

### Linux desktop app (AppImage)

1. Download `NAI-Dreamweaver-Studio-<version>-x86_64.AppImage` from the [Releases](https://github.com/MithralDream22/NAI-Dreamweaver-Studio/releases) page.
2. Make it executable (`chmod +x NAI-Dreamweaver-Studio-*.AppImage`, or *Properties → Allow executing as program*) and run it.
3. Optional: [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) or AppImageLauncher adds it to your application menu and keeps updates in one place.

The desktop app is the same studio, plus native saving: ⬇️ opens a save dialog, and *Settings → Save every new image* writes each result straight to `~/Pictures/NAI Dreamweaver Studio` (*Settings → 📂 Open images folder*). Links to wikis and NovelAI open in your normal browser. Pen pressure works through Chromium, on X11 and Wayland.

**If it does not start:**
- *"AppImages require FUSE"* (Ubuntu 22.04 and newer): install `libfuse2` (`libfuse2t64` on 24.04), or run it with `--appimage-extract-and-run`.
- *Sandbox / namespace error* (Ubuntu 24.04's AppArmor restricts unprivileged user namespaces): run it with `--no-sandbox`, or allow the app in AppArmor.

Build it yourself with Node.js 22: `npm ci && npm run dist` (the AppImage lands in `dist/`). `npm start` runs it without packaging. Pushing a tag such as `v1.0.1` makes GitHub Actions build the AppImage and attach it to a release.

### Web version

It is also a static web page with no build step.

- **GitHub Pages:** push this folder to a repository, then *Settings → Pages → Deploy from a branch → main / (root)*. Open `https://<you>.github.io/<repo>/`. It can be installed as an app from the browser menu (PWA) and works offline apart from generating.
- **Locally:** run any static server in this folder, e.g. `python3 -m http.server 8000`, and open <http://localhost:8000>. Opening `index.html` as a file does not work (browsers block ES modules from `file://`).

NovelAI's image API allows requests from any web page, so no proxy is needed.

---

## What it does

### Generation (laid out like the NovelAI website)

- **Tooltips and messages** stay out of the way: tooltips appear beside their button (on the side with more room), and confirmation messages show over the picture, never on top of the button bars, and never block clicks.
- **Look:** opens in *NovelAI Night*, modelled on NovelAI's blue theme: navy panels, cards with a visible edge, dark prompt boxes, pale gold accents and orange text selection. The nine TrueScribe themes are in Settings.
- **Models:** NAI Diffusion **V5 Full**, **V4.5 Full** and **V4 Full**. Curated models are hidden unless you switch on *Settings → Show Curated models*.
- **V5 Full effort:** High (the normal model) or Medium (the distilled 14-step model, about 42% cheaper). Medium fixes steps, sampler and the Heavy undesired-content preset, as NovelAI does.
- **Opus V5 allowance:** with a V5 model selected, a small ring next to the effort toggle empties as your Opus V5 allowance is used, with the percentage beside it. Hover it for the approximate images left and the daily refill.
- **🐾 Furry mode:** starts every prompt with `fur dataset`. When you load settings from an image whose prompt contains `fur dataset`, that tag is not copied into your prompt; furry mode is switched on instead.
- **Text-aware presets:** when the prompt asks for text (`text`, `english text`, `holding a sign with text`, V5 `teXt:` …), text-related tags such as `no text`, `logo`, `signature` and `watermark` are left out of the quality tags and the undesired-content preset, so they don't fight what you asked for. A note under the prompt says when this is happening. Quality tags (and `reference inset`) are inserted before a `Text:` part, which NovelAI needs at the very end of the prompt, so they aren't drawn as lettering.
- **Prompt / Undesired Content** tabs, quality tags, UC presets per model.
- **Resolution directly below the prompt**, laid out like NovelAI's: the size group (Normal, Large, Wallpaper, Small, Custom) and landscape / portrait / square buttons, with the width × height you can type into. Sizes above the free size turn orange.
- **Characters:** up to 6 (V4/V4.5) or 32 (V5), reorder with the ▲ ▼ buttons or by dragging ⠿, per-character undesired content. Positions are not set per character: **📍 Positions** (under Characters, or at the top of the main view) shows every enabled character as a numbered pin on the image — the Img2Img base, the current image when it has the generation size's shape, or an empty frame of that size. Drag the pins freely on V5, snapped to the 5×5 grid on V4 / V4.5; moving a pin switches from "AI's choice" to manual. With AI's choice no positions are sent at all (every centre goes as the middle with `use_coords` off, as on NovelAI's site), and ♻️ Reuse brings back the choice an image was made with.
- **Interactions editor** (after NAIWeaver): pick an action tag (with autocomplete), Source → Target or Mutual, any number of characters on each side. The dialog shows exactly what is sent (`source#hug`, `target#hug`, `mutual#…`).
- **Vibe Transfer** in a two-column grid with **− / +** buttons for Information and Strength (±0.05, Shift ±0.01), a big yellow on/off toggle and a small delete button (from *Vibe Transfer two-column grid*). Encodings are cached, so each vibe is encoded once per model and setting. Vibes are not sent while inpainting (NovelAI's inpainting models take no Vibe Transfer); they apply again to normal generations.
- **NovelAI vibe files:** drop `.naiv4vibe` or `.naiv4vibebundle` files anywhere in the app (or pick them with ⬆ or the Vibe Transfer drop area). A picker shows every vibe in the file with its thumbnail, so you choose which to import and which to skip, and whether they go to your current vibes, the 📚 Library or both. The encodings NovelAI already made come along, so using them costs no Anlas; Information Extracted is set to a value that is already encoded for the selected model when there is one.
- **Precise Reference:** Character / Style / Character & Style / Outfit (V5), strength, fidelity (V4.5), "prefer same outfit" (V5). Each costs 5 Anlas, also at free sizes and on top of the V5 allowance, and V5 generations with a Precise Reference always run at High effort (Medium can't use it). V5 inpainting can't use Precise Reference yet, so references are left out of V5 inpaints (no extra cost, Medium stays available); switch off *Settings → Models → Ignore Precise References when inpainting with V5* once NovelAI supports it.
- **Reference and vibe presets:** ☆ on any vibe or reference saves it, with its settings, to a 📚 Library you can search, label and add from. Saved vibes keep their encodings, so using one again costs no Anlas.
- **Img2Img and Inpaint strength** are remembered separately: Img2Img starts at 0.7 (up to 0.99), Inpaint at 1 (up to 1, which redraws the masked area completely). The sliders move in 0.05 steps; type any 0.01 value into the box.
- **Image settings:** steps, guidance, rescale, seed (random / reuse last), sampler, noise schedule, Variety+, transparent background (V5).
- **Cost on the button:** free, uses the V5 allowance, or the Anlas estimate (NovelAI's own formula, including V5's 1.5× price).
- **History** on the right (when memory or the browser's storage runs low, the oldest images that aren't favourites are removed from it before the next image is added, and a toast says how many): a small badge on each thumbnail shows how it was made — Img2Img, Inpaint, Enhance, imported, Director Tools or canvas edit (plain text-to-image has none). Above the image, the Anlas balance sits on the left and the image's type, size and model on the right. The history's ⬆ button imports files, or (desktop app, with AI Atelier running) opens **🗂️ From AI Atelier…**: the same search window as Comix Assembly's, with AI Atelier's project, status chips, ★ and prompt search over a thumbnail grid. Click images to pick them and Import, or double-click one; they come into the history with their NovelAI metadata. AI Atelier 1.7.0 and newer also has a **Send to Dreamweaver** button: the image (or all selected ones) shows up in the history right away while Dreamweaver is open, or as soon as it starts. A 💾 in the corner marks images you have already downloaded (also automatic saves). Favourites, drag a thumbnail into Vibe Transfer / Precise Reference, right-click menu, ← / → to browse. Imported PNGs keep their NovelAI metadata (also NovelAI's hidden copy in the alpha channel, when a site stripped the text). Images Dreamweaver encodes itself (inpaint blends, Focus / Re-Stitch, canvas edits and exports) carry NovelAI's settings chunks plus Dreamweaver's own, so they still have their settings after a download and import, and ♻️ loads prompt, characters, interactions and settings back (not the seed — 🌱 copies that). If the prompt or undesired content contains a quality-tag set or an undesired-content preset of that model (in any order, also without the text tags), those tags are left out and the matching preset is switched on instead.
- **Director Tools:** remove background, line art, sketch, colorize, emotion, declutter. Each entry shows its price for the current image: free on Opus up to 1 megapixel, otherwise priced like a 28-step generation of the image scaled into 1–3 MP; background removal always costs Anlas (3× that + 5).

### Prompt editor

- **Strength in one gesture:** select text and press **Ctrl+B** (or the `::` button) to wrap it as `1::text::`. Then **hover over it and scroll**: each notch changes the strength by 0.05 (Shift: 0.01). The amount per notch is in Settings.
- **Ctrl+↑ / Ctrl+↓** change the strength of the weighted part (or tag) at the caret; **Ctrl+Shift+B** removes the weight.
- Weighted parts are tinted warm (stronger) or cool (weaker); `{ }` and `[ ]` are highlighted too.
- **Autocomplete** from ~40,000 Danbooru and ~51,000 e621 tags with post counts and aliases (typing an alias finds the real tag). Artist tags are inserted as `artist:name`. Choose the sources in Settings.

### Tag order assistant

On by default (Settings → Prompt editor):

- **Related tags stand out together.** Tags are recognised as subject, character, species, perspective, pose, action, body, attire, object, scene or style, using the Danbooru and e621 tag-group wikis. Each tag gets a faint underline in its group's colour. Hovering one highlights the whole run of neighbouring tags from the same group and shows a tooltip such as *Body · Hair style, Eyes, Expression*. Tags the assistant doesn't recognise don't break a run.
- **Character prompts get an order check** for the usual order: boy / girl → character tags from existing series → species → perspective → pose → action → body (appearance, genitals, expression, hair, eyes…) → attire → the rest. A small bar under each character prompt shows the groups present and either *✓ in order* or what is out of place, with **⇅ Sort** to fix it. Weighted groups and a `text:` block stay intact.
- **New tags land in the right place.** In character prompts, a tag picked from autocomplete or the Tag Library is inserted where its group belongs instead of at the caret. You can turn this off on its own.

The main prompt has no fixed order, so it only gets the grouping.

### Tag Library (🏷️)

- The **tag group wikis of both sites** — [Danbooru tag groups](https://danbooru.donmai.us/wiki_pages/tag_groups) and the [e621 tag group index](https://e621.net/wiki_pages/1671) — with the same categories and headings, ~200 Danbooru and ~60 e621 group pages bundled for offline use.
- Click a tag to add it to the prompt you were editing; **Shift+click** (or right-click) opens the tag's wiki, fetched live and cached.
- Search tags and groups, and see which groups a tag belongs to.
- **↻ Refresh from wiki** reloads any group page from the site.

### Chunks (👥)

Grown from *Character Chunks* into a drawer with four kinds of reusable pieces (after NAIWeaver's presets, styles and wildcards):

- **👤 Characters:** prompt, undesired content, optional **outfits** and a thumbnail taken from the current image. **👤+ Add** adds the character; clicking an outfit adds the character wearing it. Save any sidebar character from its ⋯ menu.
- **✂️ Snippets:** any prompt text, inserted with ⤵ or dragged into a prompt.
- **🎨 Styles:** a prefix, suffix and negative wrapped around every generation while active, optionally limited to V5, V4.5 or V4. Active styles show as chips under the prompt.
- **🎲 Wildcards:** write `__name__` in any prompt (main, character or undesired content). Each generation replaces it with one line, picked at random, in order, or shuffled without repeats; wildcards can nest. The resolved prompt is stored with the image, so Enhance and ♻️ reuse what was actually sent.

Cards show the tags coloured by group, can be pinned ★, filtered by category, searched and reordered by dragging. Typing a chunk's name in a prompt suggests it in autocomplete, and typing `__` suggests wildcards. Import / export as JSON (`.txt` files import as wildcards).

### Enhance (upscale)

One click on **✨ Enhance** upscales the current image with **V5 Full, High effort, strength 0.2, noise 0, Max** — whatever model made the image. The settings are tucked behind the **▾** next to the button (model, effort, strength, noise, Max / 2× / 1.5× / 1×). The button shows the estimated cost (free, V5 allowance or Anlas); its tooltip adds the output size. Max always costs Anlas, even on Opus.

### Canvas: layers, painting and inpainting

Open any image with **🎨 Canvas**. The workspace keeps NovelAI's layout:

- **Left: the main sidebar**, with two tabs whose switch replaces the app name at the top of the sidebar (picking a tool opens its options; the larger **✎ Prompt** button takes you back): **✎ Prompt** is the same sidebar as outside the canvas (model, prompt, characters, vibes, references, image settings), with a **canvas card** in place of resolution and base image: Img2Img / Inpaint strength, noise or colour correction and the generation area. **🛠 Tool options** holds the settings of the selected tool, with the **🎨 colour wheel** built in for the tools that use colours. **◧** hides the sidebar. There are no resolution controls: the canvas size is the image size (use **⤡ Extend** to change it).
- **Top: the tool ribbon.** **Layers** fill the wider right column; **⇥** folds it away to a slim strip on the right (**⇤** brings it back). Some tools add a small floating **settings node** at the top left of the canvas (the mask brush size). The colour wheel (hue ring + saturation/brightness triangle, hex input, foreground / background, recent colours and palettes: your own, skin tones, hair, eyes, pastel, vivid, greys) sits in the tool options of Brush, Text, Bubble, Shapes and FX. With the brush it sets the paint colour; text, bubbles, shapes and FX show their colours as swatches (text, outline, bubble fill, line, ink…): click one and the wheel edits it.
- **Generate** sends the flattened visible layers: **Img2Img** without a mask, **Inpaint** with one. An Img2Img result is added as a new layer on top. While an inpaint job is prepared, every 🎭 Inpaint results group is switched off and back on afterwards, so the job starts from the picture underneath and a low strength builds on your base image, not on the last attempt. **Inpaint results** are blended back with a soft edge: Dreamweaver asks NovelAI not to paste the original back itself (its hard paste on the 8×8 grid leaves faint block seams) and fades the result into the kept picture over a couple of blocks outside the mask, like NovelAI's own site. They collect in the automatic **🎭 Inpaint results** group right above the background layer: each result layer holds only what changed (the masked 8×8 blocks NovelAI redrew, the rest stays transparent), its rows are half height (they are meant to be temporary), and only one result is shown at a time: the newest, or whichever you switch on to compare, and they are numbered #1, #2… — the count restarts when the generation area or the prompt changes. The group's **⤓ Merge** button merges the visible result into the background layer (the bottom layer, wherever the group sits), removes the group and clears the mask (one undo step brings all of it back).
- **📍 Positions** dims the image and shows every enabled character as a numbered pin, the same view as in the main window.
- **🖼️ Use as base** sends the flattened canvas (and mask) to the sidebar's Image2Image card; **💾 Save** stores it in history.

**Layers.** Pixel layers hold painting, fills, FX and generation results. **Object layers** (pasted or dropped images, cut / copied selections, stamps, text, shapes) stay transformable — move, scale, rotate, flip and **📐 Perspective** with four corner pins and edge handles (true perspective, not a skew) — until you rasterise them. Each layer has visibility, opacity, 15 blend modes and (pixel layers) **🔒 alpha lock**; drag rows to reorder, double-click to rename. The ⋯ menu has Free transform (Ctrl+T turns pixels into a transformable object), Rasterise, Clear, Layer → inpaint mask, Save as stamp, Merge visible and Flatten. Everything is undoable. **Groups** (📁, Ctrl+G) collect layers: fold / unfold, hide and show them together, give the group its own opacity and blend mode (the group is blended as one picture, like in GIMP), drag layers in and out (or ▲ ▼ at the group's edge), and use the group menu to rename, move, merge into one layer, ungroup or delete. Groups are kept in Dreamweaver projects; GIMP sees the layers without the groups. Moving a pixel layer past the image edge doesn't cut it off: the part outside is kept (and saved in projects as an overhanging GIMP layer) and comes back when you move it in again. While moving, layer edges snap lightly to the image edges (switch it off in the Move options, or hold Alt). **Right-click a layer** for its menu: convert a pixel layer to an object layer (to scale, rotate and warp it freely) or an object to pixels, rename, duplicate, hide, lock transparency, merge down, group, mask from layer, save as stamp, clear, delete. Images dropped onto the canvas come in at their own size as object layers.

**Generation area: 🎯 Focus area (the Re-Stitcher).** In the canvas card or the **🎭 Mask** tool options (its **🎯 Area** mode, key A, moves and resizes the box) you choose what NovelAI gets:

- **Whole image** — the whole image, as before.
- **🎯 Focus area** — draw a box around the part to change (the mask must be inside; the box grows to include it). Only the box is sent, and the result is stitched back into the untouched rest — so any image works and keeps its full size, also ones bigger than NovelAI accepts. **Sent at:** **≤ 1 MP · free** (default: NovelAI's free size, so small boxes are scaled up for more detail and big ones down — free with Opus), **≤ 3 MP** (more detail, costs Anlas) or **1:1 pixels** (the box's own pixels, shrunk only past 3 MP). **NovelAI shapes** (on by default) keeps the box at the proportions of NovelAI's sizes — square 1024×1024, portrait 832×1216 or landscape 1216×832, whichever is nearest — so it is sent at exactly that size; dragging the handles keeps the shape. **Cap at the free size** (off by default) stops the box at NovelAI's free size — 1 MP, or exactly the shape's size with NovelAI shapes on — so it always goes out 1:1 and free (if the mask is bigger, the box stays big enough for it, with a warning). **Keep-free border** (off by default; 8–128 px in steps of 8, measured in what NovelAI gets, so 8 = one latent block) keeps a band just inside the box free of mask on the sides that meet the rest of the image, so nothing changes at the seams and the result stitches in seamlessly; the band shows hatched on the canvas, and mask painted into it is left out. Inpaint results go back through the mask; Img2Img boxes have their inner edges faded into the kept image so there is no visible seam. The sidebar's Img2Img / Inpaint card offers the same as a switch (a box around the mask, at the free size) for images in the main view.

In the canvas the result layer of a focus-area generation only holds the part that changed; the history always gets the full, stitched image.

**Inpaint mask.** The canvas opens on the mask tool (**🎭 Mask**, Q). By default its pen and eraser paint whole **8 px blocks**, exactly the grid NovelAI reads the mask in, like the mask brush on NovelAI's website: the brush is a fixed pattern of blocks that jumps from block to block, so it keeps the same shape wherever the pointer is, and [ / ] change it one block at a time (round, or **■ Square**; switch **▦ 8 px blocks** off for a smooth pen — the mask is snapped to the grid when it is sent anyway), **X** switches pen ⇄ eraser, **A** edits the generation area, `[ ]` size, the size slider stops only at 25 / 50 / 100 / 150 / 200 / 250 (click a number, or press **1–6**; the box takes any size), and the floating node at the top left of the canvas has the same slider — its icon switches pen ⇄ eraser. The mask options also hold a linked copy of the sidebar's Inpaint / Img2Img card (strength, colour correction, generation area, keep mask): changing one changes both. **🎨 Display ▾** opens NovelAI-style settings: 10 mask colours, opacity, border, pattern (solid, diagonal, crosshatch, dots, grid, checker, hearts) and a preview of the exact 8px blocks NovelAI receives. While the 8px preview is on, the mask brush outline (and the brush outline when *Also mask* is on) shows the 8×8 blocks it will paint instead of a circle. **H** keeps the mask visible while other tools are active. Grow / shrink, invert, mask all, from selection, from layer.

Tools (ported from the Creative Studio userscripts):

| Tool | Key | What it does |
|---|---|---|
| 🖌️ **Brush** (Brushworks) | B, 1–7 | Paints on the active layer. Size slider with stops at 2 / 5 / 10 / 20 / 40 / 80 / 150 / 250 (also on the floating node, whose icon switches brush ⇄ eraser). Taper pen, hard ink, soft airbrush, smudge, eraser (to transparent or background colour), flood fill (tolerance, edge grow, connected/all, sample all layers), eyedropper (or hold Alt). Pen pressure → size / opacity, stabilizer, hardness, blend modes, pen eraser end, Shift+click straight lines, `[ ]` size, E eraser, G fill, I eyedropper, X swap colours, D reset. **🎭 Also mask** adds each stroke to the inpaint mask. Colours come from the 🎨 colour wheel in its options. |
| 🎭 **Mask** | Q | See above. |
| ⬚ **Select** (Core) | M / W | Rectangle, polygon, **outline-aware magic wand** (tolerance, gap close, grow, feather; Shift adds / Alt removes enclosed areas; drag sideways to tune), paint / erase selection, from layer, from mask. **Cut to layer** (Enter / Ctrl+X) and **Copy to layer** (Ctrl+J) make a transformable object right where the pixels were; fill, delete, + / − mask, save as stamp, Ctrl+C to the clipboard, Ctrl+V or drop files to paste as a new layer. |
| ✥ **Move & Transform** | V | Auto-selects the layer you click. Drags pixel layers; object layers get handles (corners keep the ratio, Shift frees it; pink dot rotates, Shift snaps 15°), **P** for perspective, numeric X / Y / W / H / angle, center, fill canvas, rasterise (Enter). Arrows nudge. |
| 🔤 **Text** | T | Works like GIMP: **click the canvas to open a text box and type straight into it**, or drag to make a box of a set size. The handles around the box **resize the box afterwards** (the text re-wraps, the letters keep their size); ↔ Auto size lets it grow with the text again. Click a text layer to edit it, drag it to move it. Clicking outside finishes the box (Esc / Ctrl+Enter too); a box left empty is removed. Caveat / Merriweather / Barlow / Bangers / Comic Neue and more, bold, italic, alignment, fill, outline, line height, letter spacing, drop shadow, opacity, plus transform and perspective. Scaling and rotating are in the Move tool. |
| 💬 **Speech bubble** | O | Click and type: **the bubble forms around the text as you write**. Shapes: speech oval, rounded, caption box, thought cloud (with trailing circles), shout burst, whisper (dashed). Bubble and outline colour, outline width, padding, and a tail whose tip you drag (pink dot) with adjustable width and curve. The same GIMP-style box handles resize the text box and the bubble follows. **🔗 Chain** joins bubbles: with Chain on, the next bubble connects to the selected (or last) bubble with a bridge instead of a tail, overlapping chained bubbles merge into one shape, and the bridge follows when either bubble moves. "Tail goes to" re-links or unlinks any bubble. Bubbles stay editable vector layers until rasterised; style changes apply to the bubble you're editing or have selected. |
| ◆ **Shapes** | U | Editable shape layers: rectangle (rounded), ellipse, line, arrow; fill / outline / dashed; Shift constrains. Click a shape to restyle it. |
| ⭐ **Stamps** | S | Saved snippets in folders, favourites, search, sort, drag onto folder chips, place as an object layer or arm one and click to place copies, **🖼️ add image files as stamps** (or drop them on the stamps), JSON export / import. **Place as 🔲 Reference Inset** (or right-click a stamp): the layer is called “Reference Inset”, behaves like a stamp and can have a thin black border (on by default; switch and width in the layer's properties). While a Reference Inset is visible, `reference inset` is added to the prompt like the quality tags. |
| ⚡ **Motion & Impact FX** | K | Motion lines (ink or the colour where you start, with a darker edge and fade; thickest point anywhere from start to end; echo lines on both sides of the line under the cursor or only to its left or right, staggered or all starting together, with a hover preview that turns with the mouse), smears (auto-sampled colour + darker outline), impact spikes (**Grow from shape**: press inside a shape and drag out, and the spike takes the shape's fill, outline colour and outline width, its base melting into the body; or drag along an outline to lay a **row** of spikes; **Free** keeps the old look), shockwaves (zig-zag fan or rays, auto contrast + halo), tremble marks. Staged as a batch; ✓ Commit (Enter) puts them on a new FX layer (or the active layer). |
| #️⃣ 📏 📐 **Guides** | — | Rule of thirds, ruler (distance + angle, Shift snaps), perspective guides: one-point, two-point, dual mirrored, tri-axis, with draggable vanishing points. |

Navigation: wheel zooms (or Ctrl+wheel if you turn that off), middle mouse or Space+drag pans, two fingers pan and pinch on touch screens, Shift+F fits. Middle-click never pastes. The brush and mask outlines replace the arrow only while the pointer is over the canvas and the outline is big enough to aim with (with a centre mark); anywhere else you get the normal cursor. Mouse and stylus always use the tool and stay out of each other's way: a stroke ignores every other device until it ends, so you can switch between them at any time. Fingers follow the **touch switch** in the canvas top bar (also in Settings): **Auto** (fingers paint until you use a stylus, then they pan and pinch-zoom), **Fingers pan**, or **Fingers paint**. Undo / redo: Ctrl+Z / Ctrl+Y (40 steps).

### Saving, exporting and projects (.xcf)

- **💾 Save ▾ → Save project (Ctrl+S)** stores the whole canvas — every layer, the inpaint mask and the generation area — as a **GIMP `.xcf` file**. Open it again with **📂 Open** (Ctrl+O), by dropping it on the main viewer, or with the ⬆ import button, and everything is still editable: text, speech bubbles (chains included), shapes, pasted images with their transforms and perspective.
- **GIMP** opens the same file: you get ordinary layers with their names, positions, opacity, blend modes and visibility, plus the inpaint mask as a channel. Dreamweaver's own layer data travels inside the file as GIMP "parasites", which GIMP keeps when you save over it — so a project edited in GIMP still re-opens editable here (if you paint on a text or bubble layer in GIMP, Dreamweaver redraws it from its text). Plain GIMP files open too: layers become pixel layers, layer groups come in as one layer, layer masks are applied. 8-bit RGB / grey images only; GIMP 2.10 blends semi-transparent layers in linear light, so those can look slightly different here.
- **🖼️ Export image… (Ctrl+Shift+E, or ⬇️)** flattens the visible layers into PNG, JPEG or WebP at 50 / 100 / 200 %.
- **Save flattened image to history** keeps the old behaviour.

### Downloads folder

Settings → **Downloads** sets the folder every ⬇️ download, export and project save goes into, without asking. In the desktop app that is a real folder of your choice (default `~/Pictures/NAI Dreamweaver Studio`); in Chrome / Edge the web version can write into a chosen folder too (the browser may ask once per session for permission), other browsers use their own download folder. Existing files are never overwritten (`name (2).png`). "Ask where to save each time" brings the save dialog back; "Also save every new image automatically" saves each generation there as well.

### Sorting downloads into AI Atelier

[AI Atelier](https://github.com/MithralDream22/ai-atelier) is the companion image library. When you click ⬇️, a small box asks how AI Atelier should file the image:
- **Status:** four tiles: Unsorted, Candidate, Final · pre-upscale or Final · upscaled (no Rejected: you don't download what you have no use for).
- **★ Favourite:** the star at the top. It starts switched on for images you starred in the history.
- **Projects:** type to find one of AI Atelier's projects, or a new name to create it (Enter picks the only match, or creates); click chips to add or remove them.
- **The download button says what happens**, for example "Download as Final · upscaled ★ → Moonlit Harbour". **Save as…** picks the folder and name instead.

The canvas's **Export image** dialog has the same options.

- **How it gets there:** the choice is written into the PNG, so AI Atelier files the image as soon as it indexes it, even if it wasn't running when you downloaded. With the desktop app and AI Atelier running, Dreamweaver also tells it directly and shows its current projects.
- **Folder not in the library:** if the download folder isn't in AI Atelier's library yet, a notice offers to add it.
- **JPEG and WebP exports** can't carry the choice inside the file, so they only reach AI Atelier while it is running.
- **Skipping the box:** tick **Use this next time without asking** in the box, or switch it off in Settings → Downloads. ⬇️ then reuses your last choice without asking. Automatic saves are never tagged.

### Extend / crop (⤢)

Fit an image into one of NovelAI's sizes — by default the free **832×1216**, **1216×832** and **1024×1024** shapes, or any other NovelAI size — by **extending** it, **cropping** it, or both:

1. Pick the target shape. **⤢ Fit (extend)** shows the whole image and adds room where the shape differs; **✂ Fill (crop)** fills the shape and crops the overhang.
2. **Canvas size** above 0 adds room around the image, below 0 crops; **Image zoom** shrinks the image inside the frame or zooms in to crop to a detail.
3. **Drag the image** to where you want it (or use the 9 position buttons). It may stick out past the frame's edges, even when it would fit inside: that part is cropped off. Dragging snaps lightly to the edges and the centre (hold Alt to place freely).
4. Any new area is filled with a blurred copy of the image, stretched edges, grey, white or black, and **masked for inpainting** (plus an adjustable, feathered overlap into the original). A pure crop has no mask.
5. The result is **scaled to the target resolution** (e.g. 832×1216), so it goes straight into the canvas or the Image2Image card, ready to inpaint or Img2Img at a free size.

---

## Shortcuts

All canvas and generate shortcuts can be changed in **Settings → Hotkeys** (click a key to change it, ＋ to add another, ↺ for the default). The defaults:

| Where | Keys |
|---|---|
| Anywhere | **Ctrl+Enter** generate · ← / → browse history |
| Prompt | **Ctrl+B** weight selection · hover + **wheel** change strength · **Ctrl+↑/↓** · **Ctrl+Shift+B** unweight · **Ctrl+Space** autocomplete · Tab / Enter accept |
| Canvas | **Ctrl+Z / Ctrl+Y** undo / redo · **Space** (hold) pan · **+ / −** zoom · **Shift+F** fit · **Tab** sidebar prompt ⇄ tool options · **Ctrl+S** save project · **Ctrl+Shift+S** save as · **Ctrl+O** open · **Ctrl+Shift+E** export · **H** show / hide mask |
| Tools | **B** brush (again: last brush) · **G** fill · **Q** mask (again: back) · **A** generation area · **M W V T O U S K** select, wand, move, text, bubble, shapes, stamps, FX |
| Brush & mask | **I** (hold) quick eyedropper · **X** swap foreground / background (mask: pen ⇄ eraser) · **E** brush ⇄ eraser · **[ ]** or **, .** size · **D** black / white · **1–7** brush presets · **1–6** mask sizes · **Shift+I** invert mask · **Delete** clear mask |
| Layers | **Ctrl+Shift+N** new layer · **Ctrl+J** duplicate · **Ctrl+G** new group · **Ctrl+E** merge down · **Ctrl+T** free transform · **P** perspective (move tool) |

Shortcuts follow your keyboard layout (Ctrl+Z is Z wherever your layout has it). Keys whose character the layout changes still work by their position when no other shortcut uses that character: on a German keyboard **[** works as **Ü**, while **]** gives **+**, which zooms — so **, .** are there for the brush size as well.

### A controller as a remote (8BitDo Micro)

**Settings → Hotkeys → 🎮 8BitDo Micro remote** shows the controller held sideways in the off hand (turned 90° counter-clockwise: shoulder buttons on the left edge, D-pad at the bottom). Click a button, pick its action, and either

- program the shown key into that button with **8BitDo Ultimate Software** (keyboard mode, switch on **K**), or
- press **🎮 Learn from the controller** and then the button: the key it sends becomes an extra hotkey for that action.

**✨ Suggested layout** starts with the most used keys: X undo, B redo, A swap colours, Y brush ⇄ eraser, D-pad zoom and brush size, R quick eyedropper, L pan, L2 fit, R2 mask, + generate. In keyboard mode the controller is just a keyboard, so it works the same through Weylus from a tablet. Home also switches the controller on and off, so it is better left free.

## Where your data is stored

| Data | Storage |
|---|---|
| API key, settings, current prompt and characters, chunks | `localStorage` (`ndws.*`) |
| History images, vibe / reference images and vibe encodings, stamps, tag-wiki cache | IndexedDB `nai-dreamweaver-studio` |

Clearing the site data for the page removes all of it. *Settings → History → ⤓ Export settings* saves one file with everything you need on another device: settings, prompt and characters, chunks, hotkeys and the 8BitDo remote, tool settings, stamps, saved vibes and precise references (with their encodings), and, if you leave the switch on, your NovelAI key. The image history is not included. *⤒ Import* on the other device loads it (it replaces that device's settings, stamps and saved images; its history stays). Stamps also have their own export.

The desktop app also keeps a small log (`dreamweaver.log` in its config folder, `~/.config/NAI Dreamweaver Studio`) with errors, crashes and one line per generation (model, size, no prompts, no key). **Settings → About → 📄 Open log** shows it. If the window ever crashes it reloads by itself and says so.

## Updating the tag data

`data/` holds a snapshot of the Danbooru and e621 tag lists and tag groups. To refresh it:

```sh
python3 tools/build_tag_data.py            # everything (about 10 minutes, rate-limited)
python3 tools/build_tag_data.py --groups-only
python3 tools/build_tag_data.py --tags-only e621
python3 tools/build_tag_buckets.py        # tag-order groups from the tag-group data (no network)
```

Single group pages can also be refreshed from inside the Tag Library.

## Project layout

```
index.html, css/app.css, sw.js, manifest.webmanifest
desktop/              Electron shell for the Linux app (main.js, preload.js); package.json holds the build config
.github/workflows/    AppImage build on version tags
js/main.js            entry point
js/state.js           settings + current generation state (localStorage)
js/db.js              IndexedDB wrapper
js/themes.js          TrueScribe themes and backdrop
js/generate.js        jobs, Enhance, Director Tools, history, vibe / reference processing
js/regions.js         Focus area (Re-Stitcher): box planning, NovelAI shapes, stitching results back
js/tooltips.js        App tooltips placed beside their controls
js/xcf.js             GIMP XCF reader / writer (layers, channels, parasites; RLE / zlib tiles)
js/downloads.js       download folder (desktop folder / File System Access) and saving
js/atelier.js         AI Atelier link: status / ★ / projects for downloads (PNG chunk + local API)
js/chunkEngine.js     styles and wildcards applied at generation time
js/api/               NovelAI client, model table, request builder
js/ui/                sidebar, prompt editor, characters & interactions, positions view, references, stage & history,
                      settings, chunks, tag library, widgets
js/editor/            canvas editor (shell + layer model, canvas card, brush, mask, select,
                      layers + move/transform, perspective transform, text & speech bubbles
                      (textTools.js), shapes, generation area, projects + export (project.js), FX,
                      guides, stamps, extend)
js/tags/tags.js       tag search, wiki fetching, tag-group parsing
tools/build_tag_data.py, tools/build_tag_buckets.py
```
