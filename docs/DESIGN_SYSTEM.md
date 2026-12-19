# Storefront design

The storefront pairs a Georgia serif for the wordmark and editorial headlines
with a system sans serif for controls and longer text. The hero uses a single
floral photograph and a direct catalog link. Category controls sit in a
scrollable band on small screens. Catalog cards give product photography a
consistent 4:3 frame, with pricing and stock information from the catalog.

| Role | Token | Color |
| --- | --- | --- |
| Canvas | `paper` | `#FAF8F3` |
| Surface | `card` | `#FFFFFF` |
| Primary controls | `pine` | `#264638` |
| Main text | `ink` | `#242823` |
| Supporting text | `stone` | `#626860` |
| Decorative dividers | `line` | `#D6CDBF` |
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
