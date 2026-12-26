# Images

An app makes the pictures it keeps smaller: a thumbnail for a list, a cover, a photo light enough for a
page.

```ts
import { action, z } from "@stackforge/sdk";

export const addPhoto = action(
  {
    name: "photos.add",
    description: "Keeps a photo and its thumbnail.",
    access: "write",
    input: z.object({ key: z.string() }),
  },
  async ({ key }, { images }) => {
    const { width, height } = await images.resize(key, {
      save: `thumbs/${key}`,
      width: 400,
      height: 300,
      fit: "cover",
    });
    return { width, height };
  },
);
```

- `key` is a file of `ctx.files`, which a browser may have sent there. The smaller picture is kept under
  `save`; the bytes never pass through the app.
- With a `width` or a `height` alone, the other follows. With both, `fit: "inside"` keeps the whole
  picture within them, and `fit: "cover"` fills them and cuts what goes past.
- `format` is `jpeg`, `png` or `webp`. Without it, a picture that lets something show through is a PNG, any
  other a JPEG. `quality` (1 to 100, 80 without it) is that of a JPEG. A WebP is written without loss: good
  for a drawing, heavy for a photo.
- `resources.blob` must accept the type that is written.

A photo is turned the way it was held, and keeps its colours. What the phone wrote in it (where, when,
with what) is left out. A picture is never made larger than it is.

`testApp` works on the pictures for real, with the same engine.

## Limits

| | |
| --- | --- |
| Read | JPEG, PNG and WebP, up to 32 MB |
| JPEG | 100 million pixels; 12 million for a progressive one |
| PNG and WebP | 12 million pixels; 4 million with 16 bits a colour |
| Written | 4096 pixels a side, 16 MB; 6 million pixels for a WebP |

A JPEG of more than 12 million pixels is read at a half or a quarter: what is written may be smaller than
what was asked. A file that is not a picture is refused with `CONFLICT`, one past a limit with
`TOO_LARGE`. One picture is worked on at a time: for a whole album, use a `trigger()` or a `workflow()`.
