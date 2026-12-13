# Recorded sounds (optional)

Every sound in Blockhaven is synthesised at runtime. To use real recordings instead, put audio files (`.ogg`, `.mp3` or `.wav`) in this folder and list them in `manifest.json`. A sound bank that has at least one file that loads uses the recordings. Every other bank stays synthesised, and missing or broken files are skipped.

```json
{
  "step.grass": ["steps/grass1.ogg", "steps/grass2.ogg", "steps/grass3.ogg"],
  "creature.cow": { "files": ["animals/cow1.ogg", "animals/cow2.ogg"], "gain": 0.8 },
  "loop.wind": ["ambience/wind.ogg"]
}
```

- Each bank picks a random file every time it plays, never the same one twice in a row, and varies the pitch slightly. Three to six takes per bank sounds natural.
- `gain` scales a bank's volume (default 1).
- `loop.*` banks use their first file as a seamless loop.
- Paths are relative to this folder. Keys starting with `_` are ignored, so you can use them for notes such as `"_credits"`.

To check which banks use recordings, run `blockhaven.audio.status()` in the browser console.

## Bank names

| Group | Banks |
| --- | --- |
| Blocks | `step.`, `dig.`, `place.` and `break.` followed by a material: `grass`, `foliage`, `dirt`, `gravel`, `stone`, `wood`, `sand`, `glass`, `snow`, `cloth` |
| Animals | `creature.cow`, `creature.pig`, `creature.chicken`, `creature.deer`, `creature.squirrel`, `creature.bear`, `flap` (birds taking off), `plop` and `flop` (fish) |
| Player and UI | `hurt`, `eat`, `burp`, `pickup`, `whoosh`, `click`, `blip`, `craft`, `splash`, `swim` |
| Music instruments | `inst.piano.N`, `inst.harp.N`, `inst.bell.N`, `inst.bass.N`, where N is the MIDI note each register is rendered at (piano 43–78, harp 48–75, bell 72–90, bass 31–48); a sample replacing one should be that note |
| Ambience | `bird`, `drip`, `thunder`, `owl`, `frog`, `crackle`, `rumble` (one-shots); `loop.wind`, `loop.water`, `loop.crickets`, `loop.cave`, `loop.rain`, `loop.leaves`, `loop.underwater` (loops) |

## Licences

Use only sounds you are allowed to redistribute. CC0 or public-domain recordings are the simplest, for example Kenney's audio packs or CC0-tagged sounds on Freesound. Keep each pack's licence file alongside its sounds. Do not use sounds ripped from other games.
