import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";

import {
  declaredSecrets,
  declaredConnectors,
  declaredPersonSecrets,
  requestedPermissions,
  type AppOptions,
} from "../app.ts";
import type { TableDefinition } from "../data.ts";
import type {
  EventDefinition,
  HandlerDefinition,
  JobDefinition,
  MessageDefinition,
  PolicyDefinition,
  ScheduleDefinition,
  ScreenDefinition,
  ServiceDefinition,
} from "../declarations.ts";
import type { MailDefinition, WebhookDefinition } from "../trigger.ts";
import { definitionOf, definitionsIn, type Branded, type DefinitionKind } from "../definition.ts";
import type { ComputeDefinition } from "../compute.ts";
import type { OperationDefinition } from "../operations.ts";
import type { RouteDefinition } from "../route.ts";
import { checkSealed } from "../sealed.ts";
import type { FlagDefinition, SettingDefinition } from "../setting.ts";
import type { WorkflowDefinition } from "../workflow.ts";
import { checkRelations } from "./columns.ts";
import { documentOf, type Carried } from "./shared-documents.ts";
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
  /** The operations of other apps this one consumes (Bridges v1), by name. */
  readonly consumes = new Map<string, Branded>();
  /** The texts edited by several people, by name: each is an action and a channel. */
  readonly documents = new Map<string, Carried>();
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
        const target = this.#mapFor(info.kind);
        if (target === undefined) continue;
        if (target.has(info.name)) {
          throw new TypeError(`Two ${info.kind} definitions are named \`${info.name}\`.`);
        }
        target.set(info.name, definition as never);
        const document = documentOf(definition);
        if (document !== undefined) this.#document(info.name, document);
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
    for (const [name, { channel, table }] of this.documents) {
      if (channel in (app.realtime ?? {}))
        throw new TypeError(`The channel \`${channel}\` is the one of the document \`${name}\`.`);
      if (!this.tables.has(table))
        throw new TypeError(`The document \`${name}\` needs the table \`${table}\`.`);
    }
    checkSealed(this.tables, app.data);
    for (const { options } of this.workflows.values())
      for (const event of options.waitsFor ?? []) this.awaited.add(event);
  }

  #document(name: string, document: Carried): void {
    this.documents.set(name, document);
    const { saved } = document;
    if (saved === undefined) return;
    // No event of the app has this name: the host alone runs it, when it is due.
    const options = { name, event: `document:${name}` };
    this.handlers.set(name, { name, options, run: saved } as unknown as HandlerDefinition);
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
      default:
        return undefined;
    }
  }

  /** The realtime channels: those app.ts declares, and one per document. */
  get realtime(): Record<string, RealtimeChannelRule> {
    const ofDocuments = [...this.documents.values()].map((d) => [d.channel, d.rule] as const);
    return {
      ...(this.app.realtime as Record<string, RealtimeChannelRule> | undefined),
      ...Object.fromEntries(ofDocuments),
    };
  }

  get channels(): string[] {
    return Object.keys(this.realtime);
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
