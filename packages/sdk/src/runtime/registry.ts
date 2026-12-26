import { bridgeName } from "@stackforge/contracts/manifest";

import {
  declaredSecrets,
  declaredConnectors,
  declaredPersonSecrets,
  requestedPermissions,
  type AppOptions,
} from "../app.ts";
import type { TableDefinition } from "../data.ts";
import type {
  BridgeDefinition,
  EventDefinition,
  HandlerDefinition,
  JobDefinition,
  MessageDefinition,
  PolicyDefinition,
  ProvidedAction,
  ProvidedEvent,
  ScheduleDefinition,
  ScreenDefinition,
  ServiceDefinition,
} from "../declarations.ts";
import type { BridgeHandlerDefinition, MailDefinition, WebhookDefinition } from "../trigger.ts";
import { definitionOf, definitionsIn, type Branded, type DefinitionKind } from "../definition.ts";
import type { ComputeDefinition } from "../compute.ts";
import type { OperationDefinition } from "../operations.ts";
import type { RouteDefinition } from "../route.ts";
import { checkSealed } from "../sealed.ts";
import type { FlagDefinition, SettingDefinition } from "../setting.ts";
import type { WorkflowDefinition } from "../workflow.ts";
import { checkRelations } from "./columns.ts";
import { workOf } from "./transfer.ts";

const BUILT_IN_LEVELS = ["read", "write", "delete", "admin"] as const;

/** What the runtime is given: definitions, or module namespaces (`import * as m`) to search. */
export type Source = Branded | Record<string, unknown>;

/** The definitions of one app, indexed by kind and name. Refuses two of the same name. */
export class Registry {
  readonly app: AppOptions;
  readonly operations = new Map<string, OperationDefinition>();
  readonly routes = new Map<string, RouteDefinition>();
  readonly screens = new Map<string, ScreenDefinition>();
  readonly tables = new Map<string, TableDefinition>();
  readonly policies = new Map<string, PolicyDefinition>();
  readonly jobs = new Map<string, JobDefinition>();
  readonly schedules = new Map<string, ScheduleDefinition>();
  readonly workflows = new Map<string, WorkflowDefinition>();
  readonly computes = new Map<string, ComputeDefinition>();
  /** The events a workflow of the app may wait for. */
  readonly awaited = new Set<string>();
  readonly events = new Map<string, EventDefinition>();
  readonly handlers = new Map<string, HandlerDefinition>();
  readonly webhooks = new Map<string, WebhookDefinition>();
  readonly mails = new Map<string, MailDefinition>();
  readonly messages = new Map<string, MessageDefinition>();
  readonly services = new Map<string, ServiceDefinition>();
  readonly publicApis = new Map<string, ServiceDefinition>();
  readonly settings = new Map<string, SettingDefinition>();
  readonly flags = new Map<string, FlagDefinition>();
  /** The operations and the events of other apps this one consumes, by name. */
  readonly consumes = new Map<string, Branded>();
  readonly bridgeHandlers = new Map<string, BridgeHandlerDefinition>();
  /** What this app publishes, by name. */
  readonly provides = new Map<string, ProvidedAction | ProvidedEvent>();
  readonly all: Branded[] = [];

  constructor(sources: readonly Source[]) {
    const seen = new Set<unknown>();
    let app: AppOptions | undefined;
    for (const source of sources) {
      const found = definitionOf(source)
        ? [source as Branded]
        : definitionsIn(source as Record<string, unknown>);
      for (const definition of found) {
        if (seen.has(definition)) continue;
        seen.add(definition);
        this.all.push(definition);
        const info = definitionOf(definition)!;
        if (info.kind === "app") {
          if (app !== undefined)
            throw new TypeError("Two app() definitions: an app has one app.ts.");
          app = definition as unknown as AppOptions;
        }
        if (info.kind === "bridge")
          for (const [name, op] of Object.entries((definition as BridgeDefinition).provides))
            this.provides.set(bridgeName(name), op);
        const target = this.#mapFor(info.kind);
        if (target === undefined) continue;
        if (target.has(info.name)) {
          throw new TypeError(`Two ${info.kind} definitions are named \`${info.name}\`.`);
        }
        target.set(info.name, definition as never);
        const work = workOf(definition);
        if (work === undefined) continue;
        if (this.workflows.has(work.name))
          throw new TypeError(`Two workflow definitions are named \`${work.name}\`.`);
        this.workflows.set(work.name, work);
      }
    }
    if (app === undefined)
      throw new TypeError("No app() definition: give the default export of app.ts.");
    this.app = app;
    checkRelations(this.tables);
    checkSealed(this.tables, app.data);
    for (const { options } of this.workflows.values())
      for (const event of options.waitsFor ?? []) this.awaited.add(event);
  }

  #mapFor(kind: DefinitionKind): Map<string, unknown> | undefined {
    switch (kind) {
      case "action":
      case "query":
        return this.operations;
      case "route":
        return this.routes;
      case "screen":
        return this.screens;
      case "table":
        return this.tables;
      case "policy":
        return this.policies;
      case "job":
        return this.jobs;
      case "schedule":
        return this.schedules;
      case "workflow":
        return this.workflows;
      case "compute":
        return this.computes;
      case "event":
        return this.events;
      case "handler":
        return this.handlers;
      case "webhook":
        return this.webhooks;
      case "mail":
        return this.mails;
      case "message":
        return this.messages;
      case "service":
        return this.services;
      case "public_api":
        return this.publicApis;
      case "setting":
        return this.settings;
      case "flag":
        return this.flags;
      case "consume":
        return this.consumes;
      case "bridge_handler":
        return this.bridgeHandlers;
      default:
        return undefined;
    }
  }

  /** The realtime channels app.ts declares. */
  get channels(): string[] {
    return Object.keys(this.app.realtime ?? {});
  }

  /** Every access level of the app: built-in and its own. */
  get levels(): string[] {
    return [...BUILT_IN_LEVELS, ...Object.keys(this.app.access?.levels ?? {})];
  }

  get permissions(): string[] {
    return requestedPermissions(this.app);
  }

  get connectors(): string[] {
    return declaredConnectors(this.app);
  }

  get secrets(): string[] {
    return declaredSecrets(this.app);
  }

  get personSecrets(): string[] {
    return declaredPersonSecrets(this.app);
  }

  /** The levels a profile of app.ts gives. */
  profileLevels(profile: string): string[] {
    const found = this.app.access?.profiles?.[profile];
    if (!found) throw new TypeError(`app.ts has no profile \`${profile}\`.`);
    return [...found.levels];
  }
}
