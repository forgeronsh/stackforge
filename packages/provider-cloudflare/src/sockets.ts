import { connect } from "cloudflare:sockets";

import type { SqlChannel } from "@stackforge/host-core";

/**
 * A connection to a database from a Worker. The runtime checks the certificate, by the public
 * authorities and for the name that is called, and reaches no private address.
 */
export function socketTo({ host, port }: { host: string; port: number }): SqlChannel {
  let socket = connect(
    { hostname: host, port },
    { secureTransport: "starttls", allowHalfOpen: false },
  );
  let reader = socket.readable.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  let writer = socket.writable.getWriter() as WritableStreamDefaultWriter<Uint8Array>;
  let closed = false;
  const watch = (one: Socket) => {
    const ended = () => {
      if (one === socket) closed = true;
    };
    one.closed.then(ended, ended);
    one.opened.catch(ended);
  };
  watch(socket);
  return {
    get encrypted() {
      return socket.secureTransport === "on";
    },
    get closed() {
      return closed;
    },
    read: async () => (await reader.read()).value ?? null,
    write: (bytes) => writer.write(bytes),
    startTls: () => {
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader() as ReadableStreamDefaultReader<Uint8Array>;
      writer = socket.writable.getWriter() as WritableStreamDefaultWriter<Uint8Array>;
      watch(socket);
    },
    close: () => {
      closed = true;
      socket.close().catch(() => undefined);
    },
  };
}
