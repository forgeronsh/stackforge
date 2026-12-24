import type { HostError } from "@stackforge/contracts/host-api";

/** A refusal of the host, thrown inside host-core and turned into a reply at the edge. */
export class Failure extends Error {
  readonly error: HostError;
  constructor(error: HostError) {
    super(error.message);
    this.error = error;
    Object.defineProperty(this, FAILURE, { value: true });
  }

  /**
   * Whether `error` is a Failure, also one made by another copy of this package (an app's tests
   * may load host-core twice: through the SDK and through the testing package).
   */
  static is(error: unknown): error is Failure {
    return (
      error instanceof Failure ||
      (typeof error === "object" && error !== null && FAILURE in error && "error" in error)
    );
  }
}

const FAILURE = Symbol.for("stackforge.host-failure");
