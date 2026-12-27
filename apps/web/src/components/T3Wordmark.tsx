import type { SVGProps } from "react";

import { C_PATH, CT3_WORDMARK_BOX, T3_WORDMARK_PATH } from "@t3tools/client-runtime/wordmark";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox={CT3_WORDMARK_BOX} xmlns="http://www.w3.org/2000/svg">
      <path d={C_PATH} className="text-brand-c" fill="currentColor" />
      <path d={T3_WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
