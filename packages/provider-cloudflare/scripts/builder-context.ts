/**
 * Puts the stackforge CLI next to builder/Dockerfile, where the image of the Builds service
 * expects it (`COPY stackforge`): the binary built for linux/amd64 with musl, as the release
 * workflow builds it. Run from this package's folder before deploying wrangler.builds.jsonc:
 *
 *   cargo build --release --locked -p sf-cli --target x86_64-unknown-linux-musl
 *   bun scripts/builder-context.ts
 */
import { chmodSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const target = "x86_64-unknown-linux-musl";
const from = join(here, "..", "..", "..", "target", target, "release", "stackforge");
const to = join(here, "..", "builder", "stackforge");
if (!existsSync(from)) {
  console.error(
    `No ${from}: build it first with cargo build --release --locked -p sf-cli --target ${target}`,
  );
  process.exit(1);
}
copyFileSync(from, to);
chmodSync(to, 0o755);
console.log(`builder/stackforge is ${from}`);
