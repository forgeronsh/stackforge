/**
 * Where the data of an Organization lives. Every Durable Object that keeps Organization data
 * (Org Hosts, App Hosts, app databases) is created in the `eu` jurisdiction: Cloudflare
 * then keeps it, and runs the object, in the European Union only. Without it, an object is
 * placed near its first caller, which put the first ones in the United States.
 * The control plane (Control) is not moved: it keeps the list of Organizations and the system
 * apps' registry, no member data, and the registry would be lost.
 *
 * A jurisdiction is part of an object's id: an id made with it is not the id of the same name
 * made without it, so a name moved here starts empty.
 */

/** The same namespace, restricted to the EU jurisdiction (a namespace without one stays as is). */
export function eu<T extends DurableObjectNamespace<never>>(ns: T): T {
  const restricted = (ns as unknown as { jurisdiction?: (jurisdiction: "eu") => T }).jurisdiction;
  if (typeof restricted !== "function") return ns;
  try {
    return restricted.call(ns, "eu");
  } catch {
    // The local workerd (the tests) has no jurisdictions: the namespace stays as it is.
    return ns;
  }
}

/** The stub of the object named `name`, in the EU jurisdiction. */
export function euStub<T extends Rpc.DurableObjectBranded | undefined>(
  ns: DurableObjectNamespace<T>,
  name: string,
): DurableObjectStub<T> {
  const scoped = eu(ns as DurableObjectNamespace<never>) as unknown as DurableObjectNamespace<T>;
  return scoped.get(scoped.idFromName(name));
}
