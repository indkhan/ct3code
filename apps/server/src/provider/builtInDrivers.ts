import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@t3tools/provider-acp-registry/server/driver";
import { AntigravityDriver, type AntigravityDriverEnv } from "./Drivers/AntigravityDriver.ts";
import {
  AntigravityCloudDriver,
  type AntigravityCloudDriverEnv,
} from "./Drivers/AntigravityCloudDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { ClaudeCloudDriver, type ClaudeCloudDriverEnv } from "./Drivers/ClaudeCloudDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import { CodexCloudDriver, type CodexCloudDriverEnv } from "./Drivers/CodexCloudDriver.ts";
import { CopilotDriver, type CopilotDriverEnv } from "@t3tools/provider-copilot/server";
import { CursorDriver, type CursorDriverEnv } from "@t3tools/provider-cursor/server";
import { FxDriver, type FxDriverEnv } from "@t3tools/provider-fx/server";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@t3tools/provider-opencode/server/driver";
import { MuseDriver, type MuseDriverEnv } from "@t3tools/provider-muse/server/driver";
import { PiDriver, type PiDriverEnv } from "@t3tools/provider-pi/server/driver";
import type {
  AnyProviderDriver,
  ProviderUsageReaderEnv,
} from "@t3tools/provider-core/server/driver";
import { KiroDriver, type KiroDriverEnv } from "@t3tools/provider-kiro/server";

export type BuiltInDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityCloudDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | ClaudeCloudDriverEnv
  | CodexDriverEnv
  | CodexCloudDriverEnv
  | CopilotDriverEnv
  | CursorDriverEnv
  | FxDriverEnv
  | KiroDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv
  | MuseDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  CodexCloudDriver,
  ClaudeDriver,
  ClaudeCloudDriver,
  CursorDriver,
  FxDriver,
  OpenCodeDriver,
  CopilotDriver,
  AntigravityDriver,
  AntigravityCloudDriver,
  KiroDriver,
  PiDriver,
  MuseDriver,
  AcpRegistryDriver,
];

export type BuiltInUsageReadersEnv =
  | ProviderUsageReaderEnv<typeof ClaudeDriver>
  | ProviderUsageReaderEnv<typeof CodexDriver>
  | ProviderUsageReaderEnv<typeof OpenCodeDriver>
  | ProviderUsageReaderEnv<typeof AntigravityDriver>
  | ProviderUsageReaderEnv<typeof CursorDriver>
  | ProviderUsageReaderEnv<typeof PiDriver>
  | ProviderUsageReaderEnv<typeof CopilotDriver>
  | ProviderUsageReaderEnv<typeof MuseDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = [
  ClaudeDriver,
  CodexDriver,
  PiDriver,
  CopilotDriver,
  OpenCodeDriver,
  MuseDriver,
  AntigravityDriver,
  CursorDriver,
];
