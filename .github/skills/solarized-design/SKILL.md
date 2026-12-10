---
name: solarized-design
description: Apply the Solarized color system to interface design and implementation. Use when a user asks for Solarized/Solarised colors, palette guidance, or a Solarized adaptation. The complete palette and dual-mode guidance are included here; do not fetch the website for routine use.
---

# Solarized design

Use the official Solarized palette and its light/dark relationships as the source of truth. This local reference is sufficient for ordinary design work; fetch the official site only when the user explicitly asks to verify a newer release or source detail.

Official source: https://ethanschoonover.com/solarized/

## Palette

| Role | Name | Hex |
|---|---|---|
| Dark background | base03 | `#002b36` |
| Dark raised surface | base02 | `#073642` |
| Dark secondary text | base01 | `#586e75` |
| Dark body text | base00 | `#657b83` |
| Light body text | base0 | `#839496` |
| Light secondary text | base1 | `#93a1a1` |
| Light raised surface | base2 | `#eee8d5` |
| Light background | base3 | `#fdf6e3` |
| Accent | yellow | `#b58900` |
| Accent | orange | `#cb4b16` |
| Accent | red | `#dc322f` |
| Accent | magenta | `#d33682` |
| Accent | violet | `#6c71c4` |
| Accent | blue | `#268bd2` |
| Accent | cyan | `#2aa198` |
| Accent | green | `#859900` |

## Application guidance

- Use base3 and base2 for light-mode canvas and elevated surfaces; use base03 and base02 for their dark-mode counterparts. Use the base tones for text and hierarchy rather than substituting pure black and white.
- Keep accent roles consistent between light and dark modes. Solarized is designed as a unified dual-mode system, not as two unrelated palettes.
- Select accents by meaning and hierarchy. Reserve saturated accents for meaningful status, selection, or action; do not scatter colors decoratively.
- The palette intentionally uses selective, relatively low brightness contrast. Check actual foreground/background contrast for the chosen type size and theme. Accent colors are not automatically safe for small text; if a pairing misses the required contrast, use a legible base-tone foreground and retain the accent as a border, marker, or other non-text cue.
- When adapting an existing product, preserve its established identity outside the requested scope. Apply Solarized roles to the relevant surface or state rather than replacing the entire product palette without authorization.
- Do not communicate status through color alone; include text, shape, or position as a second cue.
