import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { providerCloudGitHubSetup } from "@t3tools/client-runtime/state/provider-cloud";
import { useGT, useMessages } from "gt-react";
import { CopyIcon, ExternalLinkIcon } from "lucide-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

/** Lets the user grant a cloud-capable provider GitHub access right from its account settings. */
export function ProviderCloudGitHubRow({ driver }: { readonly driver: string | null | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const setup = providerCloudGitHubSetup(driver, m);
  const { copyToClipboard } = useCopyToClipboard<void>({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt`Command copied`,
        description: gt`Run it in a terminal, then use /plugin to sign in to GitHub.`,
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy command`,
          description: thrownErrorMessage(error, m) ?? error.message,
        }),
      );
    },
  });

  if (setup === null) return null;

  return (
    <SettingsRow
      title={setup.title}
      description={
        <div className="space-y-1.5">
          <p>{setup.description}</p>
          {setup.command ? (
            <div className="flex w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-border/70 bg-background/60 py-0.5 pr-0.5 pl-2">
              <code dir="ltr" className="min-w-0 truncate font-mono text-xs text-foreground">
                {setup.command}
              </code>
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={() => copyToClipboard(setup.command!)}
                    aria-label={gt`Copy command`}
                  >
                    <CopyIcon />
                  </Button>
                }
                label={gt`Copy command`}
              />
            </div>
          ) : null}
        </div>
      }
      control={
        <Button
          render={<a href={setup.url} target="_blank" rel="noopener noreferrer" />}
          size="xs"
          variant="outline"
        >
          <ExternalLinkIcon />
          {setup.actionLabel}
        </Button>
      }
    />
  );
}
