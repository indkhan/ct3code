import { lazy, Suspense } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";

const LazyConfiguredConnectOnboardingDialog = lazy(() =>
  import("./ConnectOnboardingDialogContent").then((module) => ({
    default: module.ConfiguredConnectOnboardingDialog,
  })),
);

export function ConnectOnboardingDialog() {
  if (!hasCloudPublicConfig()) return null;

  return (
    <Suspense fallback={null}>
      <LazyConfiguredConnectOnboardingDialog />
    </Suspense>
  );
}
