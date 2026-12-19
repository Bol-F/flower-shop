# Storefront design

The wordmark and display headings use Cormorant Garamond. Controls and body
text use DM Sans with system fallbacks. The application serves its own WOFF2
subsets from Fontsource 5.3.1. The SIL Open Font Licenses are kept alongside
the fonts in `frontend/app/fonts`. The Cyrillic display faces load on demand.

The full-width hero uses one floral photograph and a direct catalog link.
The centered wordmark, category drawings and forest-green actions carry
through the storefront. The category strip scrolls horizontally on narrow
screens. A dedicated “All bouquets” control clears the category selection.
Search includes localized category names. The stock switch filters the
loaded catalog using the API's availability and stock flags.

Product images use square frames, with two columns on phones, three on
tablets and four on desktop. The favorite control stays on the photo and
quick add sits beside the price. The checkout drawer keeps its close button
and item count visible while the form scrolls, with a separate area for
notifications. Entering checkout moves focus to its heading.

| Role | Token | Color |
| --- | --- | --- |
| Canvas | `paper` | `#FDFBF7` |
| Surface | `card` | `#FFFFFF` |
| Primary controls | `pine` | `#264638` |
| Main text | `ink` | `#242823` |
| Supporting text | `stone` | `#626860` |
| Decorative dividers | `line` | `#DEDBD0` |
| Checkout input boundaries | `control` | `#8C8477` |
| Accent | `bronze` | `#B89B72` |

Use forest for primary actions, light botanical green for confirmation,
and the existing berry palette for errors. Use visible focus rings, a skip
link, and reduced motion handling. The checkout dialog uses the native dialog
primitive. The hero photo is the generated editorial WebP under
`frontend/public/studio/`; actual catalog photos and prices remain live.

The sticky header reserves space for Help so a floating button cannot cover
favorite or add-to-cart controls. The account disclosure uses native Tab
navigation. Escape closes it and returns focus to its trigger. Help restores
focus to the control that opened it, including the footer link.
