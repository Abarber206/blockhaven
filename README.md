# Blockhaven

An original voxel sandbox for the browser, built with three.js (loaded from a CDN by an import map). Every texture, model and sound is generated at runtime, so the game ships no image or audio files (you can add recorded sounds; see `sounds/`).

## Play online with friends (no server needed)

The game runs on any static web host, such as GitHub Pages: everything happens in the players' browsers.

- **Host:** open one of your singleplayer worlds, press Esc and choose **Open to Friends**. You get a six-letter join code and an invite link. Your browser runs the game for everyone, so the world is open while you play it and closes when you quit. Blocks your friends change are saved to your world.
- **Join:** **Multiplayer → Join a Friend** and type the code, or just open the invite link.
- **Friends:** everyone has a friend tag like `Alex#4821` (top of the Friends screen, and on the title screen). Add a friend by their tag and they see that you added them, with an **Add back** button. While Blockhaven is open, your friends list shows who is online, what they are playing, and a **Join** button when they're in a game you can join.

Players find each other through the free public [PeerJS](https://peerjs.com/) broker; the game itself then flows directly between browsers (WebRTC). Some strict school or office networks block direct connections. Worlds, skins and friends are saved in each browser, so a world made while playing from `localhost` isn't on the GitHub Pages copy: move it with **Singleplayer → Export** and **Import**.

## Run on your own computer

```
python server.py            # or double-click start-server.bat
```

Then open **http://localhost:8080**. `server.py` uses only the Python standard library (3.8 or newer). It serves the game and hosts a multiplayer world from the same port. The three.js CDN must be reachable the first time the page loads.

The game also runs on any static server (`python -m http.server 8080`); playing with friends then works through **Open to Friends** (above).

### An always-on server for your network

```
python server.py --world myworld --seed 1234 --mode survival --motd "Welcome!"
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--port` | 8080 | HTTP + WebSocket port |
| `--host` | 0.0.0.0 | Interface to bind to |
| `--world` | world | Save name, stored in `worlds/<name>.json` |
| `--seed` | random | World seed (used only when the world is first created) |
| `--mode` | survival | `survival` or `creative` (if omitted, an existing world keeps its saved mode) |
| `--type` | default | `default` or `flat` |
| `--motd` | "A Blockhaven server" | Message shown in the server list |
| `--max` | 8 | Player limit |

At startup the server prints your LAN address, for example `192.168.1.198:8080`. Friends on the same network can open `http://<that address>`, or go to **Multiplayer → Add Server** and enter it. The first time it runs, Windows may ask whether to allow Python through the firewall: allow it on private networks.

To play over the internet, forward the TCP port on your router, or use a tunnel such as Tailscale. The world autosaves every 30 seconds and again when you press Ctrl+C.

To host a singleplayer world, go to **Singleplayer → Export**. This downloads a `.json` file in the server's format. Put it in `worlds/` and start the server with `--world <filename without .json>`.

## Menus

| Menu | What it does |
| --- | --- |
| Singleplayer | Create, play, export, import and delete worlds. All are saved in the browser. |
| Create World | Name, seed, Survival or Creative, Normal or Superflat, difficulty (Peaceful, Easy, Normal, Hard), animals on or off |
| Multiplayer | **Servers** tab: saved servers with live ping, MOTD and player count, plus Direct Connect. **Host** tab: detects a running `server.py` and shows the addresses to share. |
| Friends | Save friends by name and server address. Shows whether their server is online, who is on it, and a Join button. |
| Settings | **Video**: render distance (up to 24 chunks), FOV, volumetric clouds, view bobbing, GUI scale, FPS and coordinates. **Controls**: sensitivity, invert Y, auto-jump. **Audio**: master, effects, creatures, ambient, music. **Account**: name and colour. |
| Skins | **Skins** (title screen, pause menu, or Settings → Account) opens the skin editor. Paint straight onto a 3D model of your player or on the flat 64×64 sheet beside it, with the same tools as the pack editor (pencil, eraser, fill, picker, line, rectangle, shade, vary, mirror, brush sizes, undo/redo, colour adjustments). Each skin has a body layer and an outer layer for hats, hoods and cloaks. You can hide parts to paint under the arms, set the model walking, running, sneaking, swinging or swimming while you paint, and turn it from any side. Keep as many skins as you like, start from six ready-made outfits, import/export PNGs, and pick one to **wear**: it shows on your first-person arm and your model, and other players on a server see it too. |
| Resource packs | **Resource Packs** (title screen or the pause menu) lists your packs: move them into *Selected* to use them, and reorder them, since the top pack wins where two change the same texture. The built-in look always sits underneath. Create, duplicate, delete, and export/import packs as `.bhpack.json` files to share. |
| Pack editor | A full-screen pixel editor for every texture: all blocks, plants, items, tools, food, effects, every animal's fur, face, eyes and wings, plus water, sun, moon, breaking cracks and your hand. Tools: pencil (right click erases), eraser, fill (Shift fills every pixel of that colour), colour picker (or hold Alt), line, rectangle (Shift for filled), shade (darken, or lighten with right click), vary (random light and dark nudges for a natural look), mirror painting, 1–3px brushes and a pixel grid. Hue, saturation, brightness and contrast adjust the whole texture, *Add natural variation* breaks up flat areas, and flips, rotation and wrap-around shifts help check seams. Undo/redo, copy/paste between textures, PNG import/export. Live previews: the block or item in 3D, **Tiled** (the texture repeated across a wall, mixed with a neighbour block, to spot repetition) and **In the world** (a little hillside with your block beside the neighbour you pick). Every change saves at once and shows in the game if the pack is in use. Keys: B, E, G, I, L, R, D, V tools · M mirror · H grid · [ ] brush size · Ctrl+Z/Y undo/redo · Ctrl+C/V copy/paste · Esc done. |
| Sky | Volumetric clouds: soft 3D cumulus raymarched through noise, drifting with the wind. Their tops glow in the sun, bellies shade grey, edges shine when you look toward the sun, they blush at sunset, go silver by moonlight, and thicken into overcast when it rains. |

## Gameplay

| Area | What's there |
| --- | --- |
| Survival | Health, hunger, saturation and air. Fall damage (hay softens landings), drowning, starvation. Mobs drop food, blocks drop items, and the inventory drops on death. Eat by holding right-click. |
| Tools | Pickaxe, axe, shovel and sword in wood, stone, iron, gold and diamond. The right tool mines much faster. Stone and ores drop nothing without a good enough pickaxe: wood for stone and coal, stone for iron, iron for gold and diamond. Tools wear out (a bar shows what's left) and swords hit hardest. |
| New recipes | Sunstone shard + stick → 6 torches. 4 shards → sunstone lamp; 9 at a table → a sunstone block. 4 spider silk → white wool; silk in an X at a table → cobweb. 4 gillback scales → 4 scale shingles. Two dripfang fangs on a stick at a table → Fang Blade (a sword that hits like iron). Smelt stone bricks → cracked stone bricks. |
| Crafting | A crafting grid: 2×2 in your backpack, 3×3 at a crafting table. Lay items out in a shape (tools are a head of material on a stick handle, a furnace is a ring of cobblestone, stained glass is glass around a flower; mirror images work too), or in any arrangement for simple recipes like planks and dyes, and take the result. The recipe book beside the grid shows each pattern: click one to lay it out for you, shift-click to craft all you can. The furnace smelts ore, sand, clay and meat (each smelt burns one coal, log or plank). |
| Creative | Flight (double-tap Space), instant breaking, no damage, and a palette of every block and spawn egg with tabs and search |
| Animals | Cows, pigs and chickens with 4 variants each; deer (doe, buck, fawn); squirrels (3 variants); bears (brown, black, polar); butterflies (5 variants); fish (trout, sunfish, perch, carp) in lakes and the sea; birds (robin, bluebird, goldfinch, sparrow, crow) in plains, forests, taiga and snow. They spawn by biome, sometimes with young. Ears flick, tails swish (faster when an animal wants food), and mouths open when they call. All creatures move smoothly: they turn with their head leading, lean into turns, nod and sway as they walk with their feet kept on the ground, breathe while standing, flinch when hit, and topple onto the ground when they die (spiders curl up). |
| Animal behaviour | Animals path around walls, up steps and out of water. They graze, peck, sniff, look around and watch you, and rest at night. Hit one and the whole herd bolts away from you. Deer stop and stare, then flee if you come close or sprint; sneak to get near. Squirrels run up the nearest tree. Deer and squirrels keep clear of bears. Bears ignore you by day; at night they rear up as a warning and charge if you don't back off, and hurting a cub angers the adults. Butterflies flit between flowers and land on them. Fish swim in schools, scatter from swimmers, and flop and suffocate on land. Birds hop and peck on the ground, perch on leaves and sing, tuck their heads in at night, and the whole flock takes off when startled (sneak to get close). |
| Monsters | Off on Peaceful, and they leave you alone in Creative. **Spiders** come out at night (and live in caves): they come in every size, mostly big (the largest are "Giant"), run at you, climb any wall in the way, cross ceilings upside down, drop on you from above and pounce. They lose interest in bright daylight. **Zombies** shamble out at night, follow you around obstacles, and burn up in open sunshine (shade, rain and water save them). **Dripfangs** hang from cave ceilings disguised as stone spikes and drop when you walk beneath. They hate light: hold a torch and they stay put, raise one and they back away. **Gillbacks** are lizard-like hunters in lakes and the sea that swim fast and follow you onto land, but they dry out there: their skin pales, after a few seconds they turn back for the water, and stranded ones weaken (rain keeps them going longer). Monsters sense you close by even around corners, and each has its own voice. Drops: spider silk, spoiled meat, fangs and scales. |
| Things to find | Underground: damp caves carpeted in cave moss with glowing glowcaps, cobwebs in tight passages, old pots holding buried loot (ore, ingots, a diamond if you're lucky), hollow sunstone geodes glowing amber deep down, and ruined stone-brick rooms half-swallowed by caves with pots, cobwebs and sometimes a sunstone lamp still burning. On the surface: cattails along lake and sea shores. Cobwebs slow you to a crawl and break a fall; a sword cuts them fast. |
| Feeding | Hold an animal's food and it follows you. Right-click to feed it: two fed adults of a kind meet and have a young one, which follows its parents and grows up in about ten minutes (feeding it speeds that up; fawns become a doe or buck). Feeding a bear makes it friendly for five minutes. Foods: cows and chickens like tall grass and ferns (cows also hay, chickens dandelions); pigs like apples, melons, pumpkins and brown mushrooms; deer like apples and ferns; squirrels like apples and brown mushrooms; bears like raw meat, raw fish and apples. |
| Blocks | 75 blocks, including torches, sunstone and sunstone lamps (light sources), glowcaps, cave moss, cobwebs, old pots, cattails, scale shingles, cracked stone bricks, a furnace, birch and spruce wood, snow, ice (slippery), sandstone, stone bricks, ores, bookshelves, pumpkins, melons, hay, 8 wool colours, 8 stained glass colours, and 12 flowers and plants |
| Biomes | Plains, forest, taiga, snowy, desert, mountains |
| Water | Water flows. Lakes and the sea are still water (source blocks) and stay put until something changes next to them: dig beside one and it flows into the gap. Flowing water spreads up to 7 blocks from its source, sloping down as it goes, heads for the nearest edge, and pours down over drops as a waterfall, spreading again where it lands only as far as it had left (so a hole in the sea floor leaves a puddle in the cave below, not a flooded cave system). Take the source away and the flow dries up behind it. Two sources with one gap between them over solid ground fill the gap with a new source. Flowing water washes away plants and torches (they drop as items). **Buckets** (three iron ingots in a V at a crafting table): right-click still water to scoop it up, right-click again to pour it out as a new source. |
| Light | Torches light the area around them with a warm, flickering glow that stays bright at night and in caves, and lights up animals and dropped items too. Stand a torch on the ground, or place it against the side of a solid block to hang it on the wall, leaning out with its flame upright (it falls off if the wall is broken). Holding a torch lights your surroundings as you walk. |
| Weather | Clear skies, rain and thunderstorms roll in over time (snow in snowy biomes and high up; the desert stays dry). Rain stops under roofs, greys the sky, thickens the fog and splashes on the ground; storms bring lightning and distant thunder. Everyone on a server sees the same weather. |
| Motion and effects | Grass, flowers and leaves sway in the wind (harder in storms), and water ripples. Dust kicks up when you sprint or land hard, the camera dips on heavy landings, water splashes, breath bubbles rise underwater, torches smoke, fireflies drift over meadows at night, and picked-up items fly into you. |
| Players | Player models turn toward where they walk and look around with their heads, with a walk cycle, sneaking pose and swing, and hold the item in their right hand. F5 cycles first person, behind and facing views. |
| Sound | Block sounds per material (steps, digging, placing, breaking), each with several varied takes. Animal voices, positioned in 3D with distance falloff and left/right panning. Reverb that grows in caves. Ambience: wind, water near lakes, birdsong, night crickets, cave drips, rain (muffled indoors) and thunder. Recorded CC0 samples can replace any sound; see [sounds/README.md](sounds/README.md). Night brings owls in the woods and frogs by the water, forests rustle in the wind, caves rumble now and then, torches crackle, and birds' wings flap as they take off. Distant sounds grow duller as well as quieter, rain under a roof turns to a dull drum, and everything muffles when your head goes under water. |
| Music | An original score composed as you play, on a soft felt piano, harp, celesta, warm string pad and bass in a long hall. Each piece states a theme, varies it and answers it, in a key and mode that fit where you are: a warm theme on the title screen, gentle pieces by day, quieter ones at night, sparse and low in caves, glassy in the snow, mellow in the rain. In the world, pieces come every few minutes with silence between. Music has its own volume slider. |
| HUD | Hearts, hunger and air bars, compass, coordinates and biome, item names, notifications, chat, player list, low-health effects |

## Controls

| Key | Action |
| --- | --- |
| WASD / mouse | Move / look |
| Space | Jump, swim up, fly up (double-tap in Creative to toggle flight) |
| Shift | Sneak (won't walk off edges; animals won't flee), fly down |
| Ctrl or double-tap W | Sprint |
| Left click | Break (hold in Survival) / attack |
| Right click | Place, use a crafting table, eat (hold), use a spawn egg |
| Middle click | Pick block |
| 1–9 / wheel | Hotbar slot |
| E | Inventory and crafting |
| Q / Ctrl+Q | Drop one / drop stack |
| T or Enter | Chat |
| / | Command |
| Tab | Player list |
| F1 / F3 / F5 | Hide HUD / debug / camera (first person, behind, facing) |
| Esc | Pause menu |

Inventory: left-click picks up or places a stack, right-click splits or places one, Shift-click moves a stack, and 1–9 over a slot swaps it with the hotbar.

## Commands

`/help`, `/gamemode survival|creative`, `/time set day|night|<n>`, `/time add <n>`, `/tp x y z` (`~` for relative), `/spawn`, `/setspawn`, `/give <item> [count]`, `/summon <animal> [variant]`, `/weather clear|rain|thunder [seconds]`, `/kill`, `/heal`, `/feed`, `/clear`, `/difficulty <level>`, `/seed`, `/list`

## Files

| File | Contents |
| --- | --- |
| `index.html`, `css/style.css` | Page, HUD and menu layout |
| `js/main.js` | Game loop, states, input, actions, commands, session boot |
| `js/menu.js` | Title, world list and creation, multiplayer, friends, settings, pause and death screens |
| `js/hud.js` | Bars, hotbar, compass, chat, notifications, inventory and crafting screen |
| `js/world.js` | Blocks, biomes, terrain generation, chunks, meshing, block light (torches, sunstone, glowcaps), cave decoration and ruins, edits |
| `js/entities.js` | Animal and monster species, models, spawning, feeding and breeding, item drops |
| `js/monsters.js` | Monsters: spider wall and ceiling crawling, dripfang ambushes, gillback swimming and drying out, zombie sunburn, hunting senses and night/cave/water spawning |
| `js/ai.js` | Animal behaviour: goals, herd alarms, steering, climbing, butterflies, fish schools, birds |
| `js/pathfind.js` | A* pathfinding over the block grid (steps, drops, swimming, wide bodies) |
| `js/items.js` | Items, inventory, drops, recipes, creative tabs |
| `js/survival.js` | Health, hunger, air, fall damage |
| `js/physics.js` | Player movement and collision |
| `js/textures.js` | Procedural texture atlas and icons |
| `js/audio.js`, `js/audio-worker.js` | Sound engine: synthesised sound banks and instruments (built in a worker), 3D audio with air absorption, reverb, underwater muffling, ambience, optional sample loader |
| `js/music.js` | Generative music: moods, composition, instruments, scheduling |
| `js/packs.js` | Resource packs: registry of every editable texture, storage, stacking and live repainting |
| `js/skin.js` | Player skins: the 64×64 sheet layout, the skinned player model, starter outfits |
| `js/skineditor.js` | The skin editor: paint-on-model and sheet views, wardrobe, poses |
| `js/packeditor.js` | The resource pack editor: pixel tools, colour and adjustments, 3D / tiled / in-the-world previews |
| `js/clouds.js` | Volumetric clouds: 3D noise texture and the raymarching shader |
| `sounds/` | Optional recorded samples and their `manifest.json` |
| `js/particles.js` | Particles: block breaking, puffs, dust, splashes, bubbles, torch flames and smoke, fireflies |
| `js/weather.js` | Weather forecast, rain and snow, lightning and thunder |
| `js/net.js` | Multiplayer client, remote player avatars, server ping |
| `js/p2p.js` | Playing without a server: the in-browser host, join codes over WebRTC, friend tags and online status |
| `js/storage.js` | Settings, profile, worlds, servers, friends and friend requests (localStorage) |
| `js/noise.js` | Simplex noise |
| `server.py` | Static file server and multiplayer host |
