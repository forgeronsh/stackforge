/**
 * The register of what was erased for good while a backup may still hold it: a restore reads it,
 * so that nothing in it comes back. It is kept beside the backups, never in one, sealed under the
 * Organization's key as they are, and says what went by its id alone.
 */
import { openBackup, sealBackup, type BackupStore } from "./backup.ts";

/** One thing erased. */
export type Erasure = ({ kind: "app"; app: string } | { kind: "person"; person: string }) & {
  /** When, in ms: only the backups taken before still hold it. */
  at: number;
};

/** Where the register of `org` is kept (outside `<org>/`, which lists backups). */
export const registerPrefix = (org: string) => `${org}.erased/`;

export class ErasureRegister {
  readonly #store: BackupStore;
  readonly #secret: string;
  readonly #org: string;

  constructor(store: BackupStore, secret: string, org: string) {
    this.#store = store;
    this.#secret = secret;
    this.#org = org;
  }

  get #key(): string {
    return `${registerPrefix(this.#org)}register.sfb`;
  }

  /** What was erased, oldest first; throws when the register does not open. */
  async read(): Promise<Erasure[]> {
    const sealed = await this.#store.get(this.#key);
    return sealed === null
      ? []
      : ((await openBackup(this.#secret, this.#org, sealed)) as Erasure[]);
  }

  /** Writes an erasure down: before it is done, or a restore could undo it unseen. */
  async add(erasure: Erasure): Promise<void> {
    await this.#write([...(await this.read()), erasure]);
  }

  /** Forgets what no backup left is old enough to hold; `oldest`: when that one was taken. */
  async prune(oldest: number): Promise<void> {
    const all = await this.read();
    const kept = all.filter((e) => e.at >= oldest);
    if (kept.length < all.length) await this.#write(kept);
  }

  async #write(erasures: Erasure[]): Promise<void> {
    await this.#store.put(this.#key, await sealBackup(this.#secret, this.#org, erasures));
  }
}
