# pi-peanut-header 🥜

A pixel-art peanut for the [pi](https://pi.dev) coding agent's terminal header.

<img src="assets/peanut.png" width="336" alt="pixel-art peanut">

- **Static header**: a hand-authored 28×26 pixel sprite drawn with Unicode half-blocks (`▀ ▄ █`) in 24-bit colour, so pixels come out about square. Empty pixels use your terminal's own background.
- **Click the peanut** (or run `/peanut`) to open a full-screen, spinning 3D ASCII peanut.
  - drag / arrows: rotate · wheel / `+` `-`: zoom · space: pause · `r`: reset · esc: close
- **Particle transition**, modelled on pi's own logo easter egg: the icon breaks into particles that swirl to the
  centre and assemble into the 3D peanut while the rest of the screen dissolves into braille dust. Closing plays it
  in reverse from the current rotation and zoom, back into the icon.
  - The screen dissolve needs pi's fullscreen mode. Elsewhere the view opens on a blank screen and the peanut grows
    from the centre.

No dependencies, no image protocols. It only needs a terminal with truecolour support.

## Install

```bash
pi install git:github.com/mqinville/pi-peanut-header
```

Or copy `extensions/peanut-header.ts` into `~/.pi/agent/extensions/`, then run `/reload` in pi.

> Don't install it both ways at once, or two extensions will try to set the header.

## Palette

| Role | Colour |
|---|---|
| Highlight | `#EAD2A4` |
| Shell | `#CFA56D` |
| Shadow | `#996537` |
| Texture / outline | `#58391F` |

To tweak the sprite, edit the `SPRITE` matrix in `extensions/peanut-header.ts`. Each character is one pixel: `.` empty, `H` highlight, `M` shell, `S` shadow, `T` texture.

## License

MIT
