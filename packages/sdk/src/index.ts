/*
 * What an app imports. Every declaration is an `export const` at the top level of its file, its
 * first argument a literal object (read by the Static Analyser without running), its code after.
 * The schemas are Zod (re-exported here, so an app has one copy).
 */
export { z } from "zod";

export {
  app,
  type AppDefinition,
  type DataRequest,
  module,
  type AppOptions,
  type Interface,
  type ModuleOptions,
  type PermissionRequest,
  type RealtimeChannel,
} from "./app.ts";
export type {
  AggregateOptions,
  Audit,
  BaseContext,
  Bridges,
  Clock,
  Context,
  Administration,
  Directory,
  DirectoryPerson,
  Email,
  Events,
  Files,
  Http,
  Ids,
  JobRun,
  Kv,
  Realtime,
  FieldFilter,
  ListOptions,
  AppTelemetry,
  Logger,
  LogLevel,
  Mail,
  MailAddress,
  MailAttachment,
  Notify,
  OrderBy,
  Person,
  RowPage,
  RowPageOptions,
  Secrets,
  TableRepo,
  Timers,
  Where,
} from "./context.ts";
export { FRAMEWORK_COLUMNS, table, type TableDefinition, type TableOptions } from "./data.ts";
export {
  CHANNEL_PERMISSIONS,
  bridge,
  consume,
  event,
  handler,
  job,
  message,
  page,
  policy,
  publicApi,
  schedule,
  screen,
  service,
  view,
  type BridgeDefinition,
  type BridgeOptions,
  type ConsumeDefinition,
  type ConsumeOptions,
  type PageOptions,
  type Channel,
  type EventDefinition,
  type HandlerDefinition,
  type JobDefinition,
  type MessageDefinition,
  type PageDefinition,
  type PolicyDefinition,
  type ScheduleDefinition,
  type ScreenDefinition,
  type ScreenOptions,
  type ServiceDefinition,
  type ViewDefinition,
  type ViewKind,
  type ViewOptions,
} from "./declarations.ts";
export {
  DEFINITION,
  definitionOf,
  definitionsIn,
  type DefinitionInfo,
  type DefinitionKind,
} from "./definition.ts";
export { entity, vo, type Named } from "./domain.ts";
export {
  ERROR_CODES,
  StackforgeError,
  domainError,
  isStackforgeError,
  type ErrorCode,
} from "./errors.ts";
export { action, query, type OperationDefinition, type OperationOptions } from "./operations.ts";
export { migrationSql, tableSql } from "./runtime/migrations.ts";
