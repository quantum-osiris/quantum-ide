# Fonts for the 3D scenes

`helvetiker_regular.typeface.json` is the font `components/dna-helix-background.tsx` loads for its 3D text. Without it the pages that show that background (`/analytics`, `/aura`, `/cli`, `/dna-lang`) fail to render.

| | |
|---|---|
| Source | `three@0.183.1` (the version in `pnpm-lock.yaml`), file `examples/fonts/helvetiker_regular.typeface.json` |
| sha256 | `d5c5467690f74061179a292af83bd85c4c551e0f106b2af99714f11184c96981` |
| Licence | MgOpen (MAGENTA Ltd., 2004), in `LICENSE` next to this file, copied from the same package directory |

The file is copied unchanged. To refresh it after a `three` upgrade, copy both files again from `node_modules/three/examples/fonts/`.
