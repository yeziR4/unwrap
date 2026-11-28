import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { WalletScreen } from "./WalletScreen";

export const metadata: Metadata = { title: "My wallet", robots: { index: false, follow: false } };

export default function WalletPage() {
  return (
    <PageShell narrow>
      <WalletScreen />
    </PageShell>
  );
}
