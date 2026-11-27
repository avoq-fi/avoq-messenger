# Avoq brand palette (official)

Source of truth for every client. Dark is the default look; light is derived. Change here, then regenerate the web themes
with `python3 clients/web/gen-themes.py`; the Android palette (`clients/android/accent-patch.py`) repeats the same values.

| Role | Dark | Light (derived) |
| --- | --- | --- |
| Canvas | `#070e1d` Midnight Navy | `#ffffff` |
| Cards / level 1 | `#0a1224` | `#f3f6fc` |
| Bubbles / fields | `#101a2c` | `#f3f6fc` |
| Borders | `#1d2b4d` (strong `#2a3a5e`) | `#d9e2f2` (strong `#c9d4ea`) |
| Header glow | `#12254d` → canvas | `#12254d` at 22% → canvas |
| Accent (default, "Ice Blue") | `#89cff0` | `#2d5bb8` (pressed `#0047ab`) |
| Text primary | `#ffffff` | `#0b1630` |
| Text secondary / tertiary | `#b9c7e6` / `#8fa0c4` | `#4d5f85` / `#8fa0c4` |
| Sender names | `#89cff0 #a8dcf5 #9fc7ff #b9c7e6 #7cc4f2 #c4e4fa` | `#2d5bb8 #1d7fc1 #0047ab #3b6fd1 #2a86c9 #1f5fa8` |
| Avatar fills | `#12254d #0f2a4a #16305e #1a2d57 #0d2340 #1c3566` | `#e1efff #ddebfa #d6e4ff #e6eefb #dceefc #e0eafb` |
| Error | `#ff6b6b` | `#e5484d` |

Optional accents the user can pick instead of Ice Blue: Purple `#7c5cff`, Green `#36c38a`, Gold `#ffb84d`, Rose `#ff6b9d`
(light variants in the generators). Surfaces never change with the accent.

## Logo

`messenger_app_icon_1024.png`: the 3D trefoil knot (one lobe up, two down) on the `#12254d → #070e1d` radial gradient.
`messenger_knot_back_900_transparent.png`: the knot alone on a transparent background.
