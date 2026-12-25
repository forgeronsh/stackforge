/**
 * What surrounds the host of a recording: the world outside and the other apps, as its header
 * describes them. The in-memory host and the tests of the cloud hosts use it, so that a
 * recording replays the same on each and never touches the network.
 */
import {
  hostError,
  type OutsideAnswer,
  type ProvidedStandIn,
} from "@stackforge/contracts/host-api";
import { resolveBridge } from "@stackforge/contracts/manifest";

import { toBase64, utf8 } from "./bytes.ts";
import { canonicalJson } from "./canonical.ts";
import { Failure } from "./failure.ts";
import type { BridgeAnswer, BridgeCall } from "./host.ts";
import type { Outside } from "./http.ts";

/** The outside world of a recording: each address answers what the header says. */
export function recordedOutside(answers: Readonly<Record<string, OutsideAnswer>>): Outside {
  return (request) => {
    const answer = answers[request.url];
    if (answer === undefined || answer.fails !== undefined)
      return Promise.reject(
        new Failure(hostError(answer?.fails ?? "unavailable", "The address did not answer.")),
      );
    const received = canonicalJson({
      body: toBase64(request.body ?? new Uint8Array()),
      headers: request.headers,
      method: request.method,
      url: request.url,
    });
    return Promise.resolve({
      status: answer.status,
      headers: answer.headers,
      body: utf8(answer.echo ? received : answer.body),
    });
  };
}

/** The other apps of a recording: found and checked as on a server, then their stand-in answers. */
export function recordedBridge(
  providers: Readonly<Record<string, Record<string, ProvidedStandIn>>>,
): (call: BridgeCall) => BridgeAnswer {
  return ({ consumed, input, person, from }) => {
    const provides = providers[consumed.app];
    const target = resolveBridge(consumed, provides);
    if (!target.ok) throw new Failure(hostError(target.kind, target.message));
    const standIn = provides?.[consumed.operation];
    if (standIn?.error !== undefined) return { error: standIn.error };
    return {
      output: standIn?.output === undefined ? { input, person: person ?? from } : standIn.output,
    };
  };
}
