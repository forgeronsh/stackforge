import { describe, expect, it } from "vitest";
import { signInPage } from "./sign-in-page.tsx";
import {
  FORGERON_ICON,
  ICON_MAX_BYTES,
  decodeIcon,
  iconResponse,
  readIcon,
  sniffIcon,
} from "./icon.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const form = (file: File) => {
  const data = new FormData();
  data.set("icon", file);
  return data.get("icon");
};

describe("sniffIcon", () => {
  it("knows the formats by their first bytes", () => {
    expect(sniffIcon(PNG)).toBe("image/png");
    expect(sniffIcon(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(sniffIcon(webp)).toBe("image/webp");
    const svg = new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="x"></svg>');
    expect(sniffIcon(svg)).toBe("image/svg+xml");
  });

  it("refuses anything else, whatever the sender called it", () => {
    expect(sniffIcon(new TextEncoder().encode("<html><svg></svg></html>"))).toBeNull();
    expect(sniffIcon(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("readIcon", () => {
  it("answers undefined when no file was chosen", async () => {
    expect(await readIcon(null)).toBeUndefined();
    expect(await readIcon(form(new File([], "")))).toBeUndefined();
  });

  it("keeps a real image, whatever its name", async () => {
    const read = await readIcon(form(new File([PNG], "logo.txt", { type: "text/plain" })));
    expect(read).toMatchObject({ type: "image/png" });
  });

  it("refuses a file that is no image, or too big", async () => {
    expect(await readIcon(form(new File(["hello"], "a.png", { type: "image/png" })))).toBe(
      "not_an_image",
    );
    const big = new Uint8Array(ICON_MAX_BYTES + 1);
    big.set(PNG);
    expect(await readIcon(form(new File([big], "a.png")))).toBe("too_big");
  });
});

describe("iconResponse", () => {
  it("answers the anvil when there is no icon, and runs nothing", async () => {
    const response = iconResponse(null);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(await response.text()).toContain("<svg");
  });
});

describe("the sign-in page", () => {
  it("names a tab icon", () => {
    const { html } = signInPage("moreau", { app: null, return: "/" }, "nonce");
    expect(html).toContain(`<link rel="icon" href="${FORGERON_ICON}"/>`);
  });
});

describe("decodeIcon", () => {
  it("reads a base64 image and refuses the rest", () => {
    expect(decodeIcon(btoa(String.fromCharCode(...PNG)))).toMatchObject({ type: "image/png" });
    expect(decodeIcon(btoa("hello"))).toBe("not_an_image");
    expect(decodeIcon("%%%")).toBe("not_an_image");
  });
});
