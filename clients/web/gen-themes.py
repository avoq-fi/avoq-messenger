"""Writes the Avoq themes and accent palettes into clients/web/config.json from the official brand palette
(brand/PALETTE.md). Run after changing a colour: python3 clients/web/gen-themes.py"""
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
CFG = HERE / "config.json"

# official dark palette (brand kit)
DARK = dict(bg="#070e1d", card="#0a1224", bubble="#101a2c", line="#1d2b4d", fg="#ffffff", sec="#b9c7e6", ter="#8fa0c4", hi="#12254d")
# light counterpart (derived: navy-tinted neutrals, same accents in their light variant)
LIGHT = dict(bg="#f3f6fc", card="#ffffff", bubble="#ffffff", line="#d9e2f2", fg="#0b1630", sec="#4d5f85", ter="#8fa0c4", hi="#e6eefb")

# id, name, dark accent, light accent, dark selection tint, light selection tint
PALETTES = [
    ("ice", "Ice Blue", "#89cff0", "#2d5bb8", "#13294a", "#e1efff"),
    ("purple", "Purple", "#7c5cff", "#6d4cf5", "#1a1f4a", "#eeeaff"),
    ("green", "Green", "#36c38a", "#1f9d6a", "#0f2a3a", "#e3f7ee"),
    ("gold", "Gold", "#ffb84d", "#b7791f", "#1c2340", "#fff3dd"),
    ("rose", "Rose", "#ff6b9d", "#c2417a", "#1e1d3f", "#ffe6ef"),
]
# sender names and avatar colours: blue family (brand), accent first
SENDERS_DARK = ["#89cff0", "#a8dcf5", "#9fc7ff", "#b9c7e6", "#7cc4f2", "#c4e4fa", "#6fb6e8", "#8fa0c4"]
SENDERS_LIGHT = ["#2d5bb8", "#1d7fc1", "#0047ab", "#3b6fd1", "#2a86c9", "#4d5f85", "#1f5fa8", "#5b7bd6"]


def theme(pid, name, accent, is_dark, tint):
    p = DARK if is_dark else LIGHT
    senders = SENDERS_DARK if is_dark else SENDERS_LIGHT
    senders = [accent] + [s for s in senders if s != accent][:7]
    return {
        "name": f"Avoq {'Dark' if is_dark else 'Light'} · {name}",
        "is_dark": is_dark,
        "colors": {
            "accent-color": accent,
            "primary-color": accent,
            "warning-color": "#ff6b6b" if is_dark else "#e5484d",
            "sidebar-color": p["bg"],
            "roomlist-background-color": p["card"],
            "roomlist-text-color": p["fg"],
            "roomlist-text-secondary-color": p["sec"],
            "roomlist-highlights-color": p["hi"],
            "roomlist-separator-color": p["line"],
            "timeline-background-color": p["bubble"],
            "timeline-text-color": p["fg"],
            "secondary-content": p["sec"],
            "tertiary-content": p["ter"],
            "timeline-text-secondary-color": p["sec"],
            "timeline-highlights-color": p["hi"],
            "reaction-row-button-selected-bg-color": tint,
            "menu-selected-color": p["hi"],
            "focus-bg-color": p["hi"],
            "room-highlight-color": accent,
            "togglesw-off-color": "#2a3a5e" if is_dark else "#c9d4ea",
            "other-user-pill-bg-color": tint,
            "username-colors": senders,
            "avatar-background-colors": senders[:3],
        },
        # Compound design tokens (newer Element Web draws sender names, avatars and most surfaces from these)
        "compound": compound(accent, is_dark, tint, senders),
    }


AVATARS_DARK = ["#12254d", "#0f2a4a", "#16305e", "#1a2d57", "#0d2340", "#1c3566"]
AVATARS_LIGHT = ["#e1efff", "#ddebfa", "#d6e4ff", "#e6eefb", "#dceefc", "#e0eafb"]


def compound(accent, is_dark, tint, senders):
    p = DARK if is_dark else LIGHT
    avatars = AVATARS_DARK if is_dark else AVATARS_LIGHT
    c = {
        "--cpd-color-bg-canvas-default": p["bg"],
        "--cpd-color-bg-canvas-default-level-1": p["card"],
        "--cpd-color-bg-subtle-primary": p["line"],
        "--cpd-color-bg-subtle-secondary": p["bubble"] if is_dark else p["bg"],
        "--cpd-color-bg-subtle-secondary-level-0": p["bg"],
        "--cpd-color-border-interactive-secondary": p["line"],
        "--cpd-color-border-interactive-primary": "#2a3a5e" if is_dark else "#c9d4ea",
        "--cpd-color-border-disabled": p["line"],
        "--cpd-color-border-focused": accent,
        "--cpd-color-text-primary": p["fg"],
        "--cpd-color-text-secondary": p["sec"],
        "--cpd-color-text-placeholder": p["ter"],
        "--cpd-color-icon-primary": p["fg"],
        "--cpd-color-icon-secondary": p["sec"],
        "--cpd-color-bg-accent-rest": accent,
        "--cpd-color-bg-accent-hovered": accent,
        "--cpd-color-bg-accent-pressed": accent,
        "--cpd-color-border-accent-primary": accent,
        "--cpd-color-icon-accent-primary": accent,
        "--cpd-color-text-action-accent": accent,
        "--cpd-color-text-link-external": accent,
        "--cpd-color-bg-accent-selected": tint,
    }
    for i in range(6):
        c[f"--cpd-color-text-decorative-{i + 1}"] = senders[i % len(senders)]
        c[f"--cpd-color-bg-decorative-{i + 1}"] = avatars[i]
    return c


cfg = json.loads(CFG.read_text())
themes, palettes = [], []
for pid, name, dark, light, tint_d, tint_l in PALETTES:
    themes.append(theme(pid, name, dark, True, tint_d))
    themes.append(theme(pid, name, light, False, tint_l))
    palettes.append({"id": pid, "name": name, "color": dark, "dark": f"custom-Avoq Dark · {name}", "light": f"custom-Avoq Light · {name}"})
cfg["setting_defaults"]["custom_themes"] = themes
cfg["setting_defaults"]["avoq_accent"] = "ice"
cfg["accent_palettes"] = palettes
cfg["system_theme_dark"] = "custom-Avoq Dark · Ice Blue"
cfg["system_theme_light"] = "custom-Avoq Light · Ice Blue"
CFG.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
print("config.json: %d themes, %d palettes, default accent ice" % (len(themes), len(palettes)))
