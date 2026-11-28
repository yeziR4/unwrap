import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { ClaimView } from "./ClaimView";

export const metadata: Metadata = {
  title: "A gift for you",
  description: "Someone sent you a piece of a company. Unwrap it.",
  robots: { index: false, follow: false },
};

export default async function ClaimPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PageShell narrow>
      <ClaimView token={token} />
    </PageShell>
  );
}
