# One Dark: todas las claves de color

Referencia para crear un tema de herdr (`~/.config/herdr-app/themes/<nombre>.json`).

Fuente principal: el tema de Zed **One Dark Pro Darker** (el que usas como tema oscuro), en
`~/Library/Application Support/Zed/extensions/installed/one-dark-pro-enhanced/themes/oneDark-Pro-darker.json`.
Al final está la paleta base clásica de Atom One Dark y el mapeo a las claves de herdr.

> Los valores de 8 dígitos (`#rrggbbaa`) llevan alfa. En los archivos de tema de herdr los colores
> deben ser `#rrggbb`, así que hay que mezclarlos sobre el fondo (`#23272e`) antes de usarlos.

---

## 1. One Dark Pro Darker (Zed): `style`

### Bordes

| Clave | Color |
|---|---|
| `border` | `#23272e` |
| `border.variant` | `#23272e` |
| `border.focused` | `#23272e` |
| `border.selected` | `#23272e` |
| `border.transparent` | `#23272e` |
| `border.disabled` | `#23272e` |

### Fondos y superficies

| Clave | Color |
|---|---|
| `background` | `#23272e` |
| `surface.background` | `#23272e` |
| `elevated_surface.background` | `#1e2227` |
| `panel.background` | `#23272e` |
| `status_bar.background` | `#1e2227` |
| `title_bar.background` | `#23272e` |
| `toolbar.background` | `#23272e` |
| `tab_bar.background` | `#1e2227` |
| `tab.inactive_background` | `#1e2227` |
| `tab.active_background` | `#23272e` |
| `search.match_background` | `#d19a6644` |

### Elementos (botones, filas, listas)

| Clave | Color |
|---|---|
| `element.background` | `#404754` |
| `element.hover` | `#2c313a` |
| `element.active` | `#2c313a` |
| `element.selected` | `#2c313a` |
| `element.disabled` | `#404754` |
| `ghost_element.hover` | `#2c313a` |
| `ghost_element.selected` | `#2c313a` |

### Texto

| Clave | Color |
|---|---|
| `text` | `#cdd3e0` |
| `text.muted` | `#7a8291` |
| `text.placeholder` | `#5c6370` |
| `text.disabled` | `#5c6370` |
| `text.accent` | `#61afef` |
| `panel.text` | `#cdd3e0` |
| `panel.text.ignored` | `#555b66` |
| `ignored` | `#555b66` |

### Iconos

| Clave | Color |
|---|---|
| `icon` | `#abb2bf` |
| `icon.muted` | `#636d83` |
| `icon.disabled` | `#5c6370` |
| `icon.placeholder` | `#636d83` |
| `icon.accent` | `#61afef` |

### Scrollbar

| Clave | Color |
|---|---|
| `scrollbar.thumb.background` | `#4e566680` |
| `scrollbar.thumb.hover_background` | `#5a6375` |
| `scrollbar.thumb.border` | `#4e5666` |
| `scrollbar.track.background` | `#23272e` |

### Editor

| Clave | Color |
|---|---|
| `editor.foreground` | `#abb2bf` |
| `editor.background` | `#23272e` |
| `editor.gutter.background` | `#23272e` |
| `editor.active_line.background` | `#2c313c` |
| `editor.line_number` | `#495162` |
| `editor.active_line_number` | `#abb2bf` |
| `editor.wrap_guide` | `#3e4452` |
| `editor.active_wrap_guide` | `#3e4452` |
| `editor.document_highlight.read_background` | `#555a6345` |
| `editor.document_highlight.write_background` | `#555a6345` |
| `editor.document_highlight.bracket_background` | `#abb2bf30` |

### Terminal (ANSI)

| # | Clave | Color |
|---|---|---|
| — | `terminal.background` | `#23272e` |
| 0 | `terminal.ansi.black` | `#3f4451` |
| 1 | `terminal.ansi.red` | `#e05561` |
| 2 | `terminal.ansi.green` | `#8cc265` |
| 3 | `terminal.ansi.yellow` | `#d18f52` |
| 4 | `terminal.ansi.blue` | `#4aa5f0` |
| 5 | `terminal.ansi.magenta` | `#c162de` |
| 6 | `terminal.ansi.cyan` | `#42b3c2` |
| 7 | `terminal.ansi.white` | `#d7dae0` |
| 8 | `terminal.ansi.bright_black` | `#4f5666` |
| 9 | `terminal.ansi.bright_red` | `#ff616e` |
| 10 | `terminal.ansi.bright_green` | `#a5e075` |
| 11 | `terminal.ansi.bright_yellow` | `#f0a45d` |
| 12 | `terminal.ansi.bright_blue` | `#4dc4ff` |
| 13 | `terminal.ansi.bright_magenta` | `#de73ff` |
| 14 | `terminal.ansi.bright_cyan` | `#4cd1e0` |
| 15 | `terminal.ansi.bright_white` | `#e6e6e6` |

### Estado (git, diagnósticos)

| Clave | Color |
|---|---|
| `created` | `#83f57d` |
| `deleted` | `#ff616e` |
| `modified` | `#e0b873` |
| `error` | `#c24038` |
| `error.background` | `#1e2227` |
| `error.border` | `#a03237` |
| `warning` | `#f5de7d` |
| `warning.background` | `#1e2227` |
| `warning.border` | `#89734d` |
| `hint` | `#7a849c` |
| `hint.background` | `#1e2227` |
| `hint.border` | `#013b64` |
| `predictive` | `#4d5970` |

### Players (cursor / selección por colaborador)

| # | `cursor` / `background` | `selection` |
|---|---|---|
| 0 (tú) | `#74ade8` | `#67769640` |
| 1 | `#be5046` | `#be504640` |
| 2 | `#bf956a` | `#bf956a40` |
| 3 | `#b477cf` | `#b477cf40` |
| 4 | `#6eb4bf` | `#6eb4bf40` |
| 5 | `#d07277` | `#d0727740` |
| 6 | `#dec184` | `#dec18440` |
| 7 | `#a1c181` | `#a1c18140` |

### Sintaxis

| Clave | Color | Estilo |
|---|---|---|
| `comment` | `#7f838c` | |
| `comment.doc` | `#7f848e` | |
| `attribute` | `#d19a66` | |
| `boolean` | `#d19a66` | |
| `constant` | `#d19a66` | |
| `number` | `#d19a66` | |
| `constructor` | `#e06c75` | |
| `property` | `#e06c75` | |
| `tag` | `#e06c75` | |
| `variable` | `#e06c75` | |
| `string.regex` | `#e06c75` | |
| `string.special` | `#e06c75` | |
| `string.special.symbol` | `#e06c75` | |
| `embedded` | `#abb2bf` | |
| `operator` | `#abb2bf` | |
| `punctuation` | `#abb2bf` | |
| `punctuation.list_marker` | `#d07277` | |
| `title` | `#d07277` | |
| `emphasis` | `#c678dd` | |
| `keyword` | `#c678dd` | |
| `keyword.operator` | `#c678dd` | |
| `enum` | `#56b6c2` | |
| `string.escape` | `#56b6c2` | |
| `function` | `#61afef` | |
| `link_text` | `#61afef` | |
| `link_uri` | `#61afef` | |
| `variant` | `#61afef` | |
| `string` | `#98c379` | |
| `text.literal` | `#98c379` | |
| `type` | `#e5c07b` | |
| `variable.special` | `#e5c07b` | |
| `predictive` | `#4d5970` | italic |

---

## 2. Paleta base clásica (Atom One Dark)

La paleta original de la que derivan todas las variantes.

| Nombre | Color | Uso |
|---|---|---|
| `mono-1` | `#abb2bf` | texto principal |
| `mono-2` | `#828997` | texto secundario |
| `mono-3` | `#5c6370` | comentarios, texto tenue |
| `hue-1` (cyan) | `#56b6c2` | escapes, enums |
| `hue-2` (azul) | `#61afef` | funciones, acento |
| `hue-3` (morado) | `#c678dd` | keywords |
| `hue-4` (verde) | `#98c379` | strings |
| `hue-5` (rojo) | `#e06c75` | variables, tags |
| `hue-5-2` (rojo oscuro) | `#be5046` | |
| `hue-6` (naranja) | `#d19a66` | números, constantes |
| `hue-6-2` (amarillo) | `#e5c07b` | tipos, clases |
| `syntax-bg` | `#282c34` | fondo del editor (One Dark normal) |
| `syntax-gutter` | `#636d83` | números de línea |
| `syntax-guide` | `#3b4048` | guías de indentación |
| `syntax-accent` / cursor | `#528bff` | cursor, foco |
| `syntax-selection` | `#3e4451` | selección |
| `ui-bg` | `#21252b` | paneles laterales |

---

## 3. Mapeo a las claves de un tema de herdr

Formato del archivo (`themes/<nombre>.json`), según `AGENTS.md` de herdr:

```json
{ "background", "foreground", "selection", "cursor"?, "ansi": [16 colores], "colors"?: { ... } }
```

Los colores de paneles se derivan de esos cuatro; `colors` los sobrescribe por nombre.
Claves de `colors` disponibles (de `theme()` en `herdr.d.ts`): background, surface, canvas,
chrome, popover, raised, hover, selected, border, input, foreground, muted, dim, accent,
accent_foreground, solid, solid_foreground, selection, working, blocked, done, idle, unknown,
ring, ansi0..ansi15.

| Clave herdr | Qué es en herdr | Origen One Dark | Valor sugerido |
|---|---|---|---|
| `background` | fondo de las terminales | `terminal.background` | `#23272e` |
| `foreground` | texto | `editor.foreground` (o `text` `#cdd3e0`, más claro) | `#abb2bf` |
| `selection` | selección de texto | player 0 `#67769640` mezclado sobre el fondo | `#343b48` (tu tema actual: `#3d4555`) |
| `cursor` | cursor de terminal | player 0 cursor (o `#528bff` clásico) | `#74ade8` |
| `surface` | fondo de paneles | `panel.background` | `#23272e` |
| `canvas` | detrás de las tarjetas | `tab_bar.background` | `#1e2227` |
| `chrome` | sidebars y barras | `status_bar.background` | `#1e2227` |
| `popover` | menús, popups | `elevated_surface.background` | `#1e2227` |
| `raised` | elementos elevados | `element.hover` | `#2c313a` |
| `hover` | hover | `element.hover` | `#2c313a` |
| `selected` | fila seleccionada | `element.selected` | `#2c313a` |
| `border` | bordes | Zed los oculta (`#23272e`); visibles: `editor.wrap_guide` | `#181a1f` o `#3e4452` |
| `input` | campos de texto | (tu tema actual) | `#1d1f23` |
| `muted` | texto secundario | `text.muted` | `#7a8291` |
| `dim` | texto tenue | `text.placeholder` | `#5c6370` |
| `accent` | acento | `text.accent` | `#61afef` |
| `accent_foreground` | texto sobre acento | fondo | `#23272e` |
| `solid` | botón primario (tinta) | `text` | `#cdd3e0` |
| `solid_foreground` | texto del botón primario | fondo | `#23272e` |
| `ring` | anillo de foco | `syntax-accent` | `#528bff` |
| `working` | agente trabajando | amarillo `hue-6-2` | `#e5c07b` |
| `blocked` | agente esperando al usuario | rojo `hue-5` | `#e06c75` |
| `done` | agente terminado | verde `hue-4` | `#98c379` |
| `idle` | inactivo | `text.placeholder` | `#5c6370` |
| `unknown` | desconocido | `comment.doc` | `#7f848e` |
| `ansi[0..15]` | paleta ANSI | `terminal.ansi.*` (orden de la tabla de arriba) | ver sección 1 |

### Plantilla lista para copiar

```json
{
  "background": "#23272e",
  "foreground": "#abb2bf",
  "selection": "#343b48",
  "cursor": "#74ade8",
  "ansi": [
    "#3f4451", "#e05561", "#8cc265", "#d18f52", "#4aa5f0", "#c162de", "#42b3c2", "#d7dae0",
    "#4f5666", "#ff616e", "#a5e075", "#f0a45d", "#4dc4ff", "#de73ff", "#4cd1e0", "#e6e6e6"
  ],
  "colors": {
    "surface": "#23272e",
    "canvas": "#1e2227",
    "chrome": "#1e2227",
    "popover": "#1e2227",
    "raised": "#2c313a",
    "hover": "#2c313a",
    "selected": "#2c313a",
    "border": "#181a1f",
    "input": "#1d1f23",
    "muted": "#7a8291",
    "dim": "#5c6370",
    "accent": "#61afef",
    "accent_foreground": "#23272e",
    "solid": "#cdd3e0",
    "solid_foreground": "#23272e",
    "ring": "#528bff",
    "working": "#e5c07b",
    "blocked": "#e06c75",
    "done": "#98c379",
    "idle": "#5c6370",
    "unknown": "#7f848e"
  }
}
```
