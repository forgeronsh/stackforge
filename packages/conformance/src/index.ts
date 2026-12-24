/**
 * The conformance suite of host-api/1: numbered guarantees (`guarantees/host-api/*.json`),
 * replayed against every implementation. The TypeScript runner drives HostFake; the Rust runner
 * (`crates/sf-serve/tests/conformance.rs`) reads the same files and drives the host of the
 * Local Runtime and of the server through its HTTP binding.
 */
export { mismatches } from "./match.ts";
export { Guarantee, GuaranteeGroup, GuaranteeId, Step, headerFor } from "./schema.ts";
export {
  GUARANTEES_DIR,
  loadGroups,
  report,
  runGuarantee,
  runSuite,
  type HostUnderTest,
  type Implementation,
  type Outcome,
} from "./run.ts";
export {
  loadRealtimeSuite,
  runRealtimeGuarantee,
  type RealtimeGuarantee,
  type RealtimePersonUnderTest,
  type RealtimeSuite,
  type RealtimeUnderTest,
} from "./realtime.ts";
