import { isProviderCloudDriver } from "@t3tools/contracts/model";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { CloudIcon } from "lucide-react";

/** Marks a subagent that runs on its provider's machines; local agents render nothing. */
export function CloudAgentTag(props: { readonly driver: ProviderDriverKind | undefined }) {
  const gt = useGT();
  if (!isProviderCloudDriver(props.driver)) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 self-center text-2xs text-info">
      <CloudIcon aria-hidden className="size-3" />
      {gt`Cloud`}
    </span>
  );
}
