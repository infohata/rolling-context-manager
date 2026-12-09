# Share media: link-preview card and clips

Layout pages used to render `assets/og-card.png` (the X / Open Graph preview) and
the share clips. The clips themselves are not in the repo.

All pages mount the normal visualisation (`assets/viz.js`) and need `?media=1`,
which switches it to media mode: a zoomed, label-light canvas whose lanes are
labelled in HTML, so the frame stays readable when shrunk to phone width.
Without `?media=1` the site renders exactly as before.

| Page | Size (CSS px) | Used for |
| --- | --- | --- |
| `og.html` | 1200 × 675 | `assets/og-card.png`: `?media=1&turn=130`, device scale 2, downscaled to 1200 × 675 (lanczos) |
| `video-landscape.html` | 1200 × 675 | 1920 × 1080 clip, device scale 1.6 |
| `video-vertical.html` | 1080 × 1350 | 1080 × 1350 clip, device scale 1 |

Query options (read by `media.js`):

- `turn=N`: static frame at turn N.
- `sched=1:8,22:4,34:8,72:4,84:16`: play, switching speed at the given turns
  (slower around eviction start at turn 28 and breakeven at turn 77).
- `speed=N`: play at a constant speed (one of 0.5, 1, 2, 4, 8, 16, 32).

When the session ends the page sets `body[data-done]` and fades in an end card
with the full-session savings.

## How the clips were made

Defaults preset, realistic cache, warm baseline, dark theme. Frames were captured
with Playwright's fake clock (`page.clock.install()`, then `clock.run_for(1000 / 30)`
and one screenshot per frame, mouse parked off-screen), so playback is
deterministic. Capture continues for 3.3 s after `body[data-done]` is set.

- Landscape: `video-landscape.html?media=1&sched=1:8,22:4,34:8,72:4,84:16`, 1200 × 675 at device scale 1.6, 35.5 s.
- Vertical: `video-vertical.html?media=1&sched=1:16,22:8,34:16,72:8,84:32`, 1080 × 1350 at device scale 1, 19.2 s.

Encoding:

```sh
ffmpeg -framerate 30 -i f%05d.png -c:v libx264 -pix_fmt yuv420p -r 30 -crf 18 -preset slow -movflags +faststart -an out.mp4
```

Rough model, not a benchmark.
