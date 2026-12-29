# The portal's fonts

The service desk portal serves its own fonts and calls no third party for them (specs/20261221-service-desk-portal,
D44, R-G1). These 14 files were copied once from the npm registry's `@fontsource` packages, version 5.3.1. The
packages are **not** dependencies: a font must not change with an install. Licence: SIL Open Font License 1.1, no
Reserved Font Name declared; each package's `LICENSE` is in `../../../public/fonts-licences/` and served with the site.

The `unicode-range` of each `@font-face` in `../../styles/fonts.css` is the one in the package's `unicode.json`.

To replace one: `npm pack @fontsource/<family>@<version>`, copy the `woff2` file and the licence, and update the
version and checksum below. `src/assets/fonts.test.ts` fails until they match.

| File | Package | SHA-256 |
|---|---|---|
| `dm-mono-latin-400-normal.woff2` | `@fontsource/dm-mono` 5.3.1 | `e1896b13b2b1bb112fac2f9571bd6c40e118746e77a4511edbf43fbb41bf3e1e` |
| `dm-mono-latin-500-normal.woff2` | `@fontsource/dm-mono` 5.3.1 | `9964608a849396bd00c4bfd7034afe03486469dcf20b4f6b8cbdfdd310369951` |
| `dm-mono-latin-ext-400-normal.woff2` | `@fontsource/dm-mono` 5.3.1 | `a52e19ebe0398c9c0f8fa28a0c5e9a6bc324f35d9f0881c9aa407d10af447175` |
| `dm-mono-latin-ext-500-normal.woff2` | `@fontsource/dm-mono` 5.3.1 | `8711f938c3f04f91e35ae64ebc7f2eecd800d2ae1c3542f6c837c758a50422f5` |
| `dm-sans-latin-300-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `80f13c410ec41f210a5553e7f420f8a51f459180019274df0b3faea314916f90` |
| `dm-sans-latin-400-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `4ab51eb2cd7305d177187908d6397474d4520663f6c6e572feb0a64f4fa80006` |
| `dm-sans-latin-500-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `19bf1984956517c35c2bd35b6cdedac12a21d6fcd3596c614ecdfb88b648909d` |
| `dm-sans-latin-ext-300-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `d45c7f5d73861db15ec16ba6c4a5e29fda548b32d382165a4afe3f9034ca13e2` |
| `dm-sans-latin-ext-400-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `962730c6ff7595f9499b0d963a3bccb2139d793f0fb31fbd87aed1881c020e0a` |
| `dm-sans-latin-ext-500-normal.woff2` | `@fontsource/dm-sans` 5.3.1 | `e0a1d21584ba00798a3dbe90ef5f8a162741d454f52ab66630f9dc41da372b3d` |
| `syne-latin-700-normal.woff2` | `@fontsource/syne` 5.3.1 | `0aad69416fc0ccf6f340647c46e759d5c6e4628d92576b279ec5ada0afbd9d35` |
| `syne-latin-800-normal.woff2` | `@fontsource/syne` 5.3.1 | `1a340e84b78c7e1e7ed24306d682fdcd6dc8cc6cb52b158fbaf22c03f7f001c3` |
| `syne-latin-ext-700-normal.woff2` | `@fontsource/syne` 5.3.1 | `f1c45224922ef9247ef025b780abff888af301b4b1bd251d11997bd0a3ab3178` |
| `syne-latin-ext-800-normal.woff2` | `@fontsource/syne` 5.3.1 | `891968b2978b2f5b054c8e79589429835f6ec3a3b884146e5e317651df37a3d3` |
