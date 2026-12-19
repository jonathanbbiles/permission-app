# Sound licences

Since 1.13.0 every Sound in Permission except the three noises is a **real field recording**,
the same approach ChordLoop takes with its instruments (`SAMPLE-LICENSES.md` there): no
synthesised rain or ocean any more. The recordings are bundled in `www/sounds/` and ship inside
the app. The app never downloads, streams or records anything to play them.

`scripts/fetch-sounds.sh` fetches the two source libraries at pinned commits;
`scripts/build-sounds.py` cuts each one to a seamless loop (edges trimmed, seam folded with an
equal-power cross-fade, whole AAC frames), brings it to -21 LUFS with a look-ahead limiter, and
encodes AAC-LC 112 kbps stereo. `www/sounds/manifest.json` records each loop's exact frame
count, which the app passes to the native player.

Brown, pink and white noise are still generated on the phone from a seeded generator.

## Credits required by licence (CC BY 4.0)

These two must be credited wherever the app is distributed, so the credit is **in the app**, at
the bottom of the Sounds screen, as well as here:

| In the app | Recording | Author | Licence |
|---|---|---|---|
| Rain (and the rain under Thunderstorm) | [rain ambience](https://freesound.org/people/alex36917/sounds/524605/) | alex36917 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Ocean | [oceanwavescrushing.wav](https://freesound.org/people/Luftrum/sounds/48412/) | Luftrum | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

Both were edited (trimmed, looped, level-matched): first by Porrumentzio for
[Blanket](https://github.com/rafaelmardojai/blanket), then by `scripts/build-sounds.py`.

## Public domain / CC0 — via Blanket (`SOUNDS_LICENSING.md`, per file)

| In the app | Recording | Author | Licence |
|---|---|---|---|
| Stream | [freesound 333987](https://freesound.org/people/gluckose/sounds/333987/) | gluckose | CC0 |
| Forest birds | [freesound 156826](https://freesound.org/people/kvgarlic/sounds/156826/) | kvgarlic | CC0 |
| Summer night | [Crickets Chirping At Night](https://soundbible.com/2083-Crickets-Chirping-At-Night.html) | Lisa Redfern | Public domain |

## CC0 or Pixabay Content License — via Moodist

Light rain, Rain on the window, Rain on a tent, the thunder in Thunderstorm, River, Waterfall,
Wind, Wind in the trees, Campfire, Rainforest, Fan, Night train, Café and Cat purring come from
[Moodist](https://github.com/remvze/moodist) (`public/sounds/`). Its README states its sounds
are licensed **CC0** or under the **Pixabay Content License**; it does not say which file is
which. Both licences allow use inside a commercial app, modified or not, with no attribution;
Pixabay's forbids selling or redistributing the sounds on their own, which bundling in an app
is not. Permission credits Moodist on the Sounds screen anyway.

| In the app | Moodist file |
|---|---|
| Light rain | `rain/light-rain.mp3` |
| Rain on the window | `rain/rain-on-window.mp3` |
| Rain on a tent | `rain/rain-on-tent.mp3` |
| Thunderstorm (thunder) | `rain/thunder.mp3` (+ `rain/heavy-rain.mp3` under it) |
| River | `nature/river.mp3` |
| Waterfall | `nature/waterfall.mp3` |
| Wind | `nature/wind.mp3` |
| Wind in the trees | `nature/wind-in-trees.mp3` |
| Campfire | `nature/campfire.mp3` |
| Rainforest | `nature/jungle.mp3` |
| Fan | `things/ceiling-fan.mp3` |
| Night train | `transport/inside-a-train.mp3` |
| Café | `places/cafe.mp3` |
| Cat purring | `animals/cat-purring.mp3` |

Left out on purpose: Blanket's white and pink noise (CC BY-SA, and the app makes its own),
Blanket's city and train (CC BY 3.0 short loops), Moodist's frogs (its croaks sit between
stretches of digital silence, which is the "too digital" sound this release removes).
