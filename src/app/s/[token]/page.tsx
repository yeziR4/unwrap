import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { SenderView } from "./SenderView";

export const metadata: Metadata = { title: "Your gift", robots: { index: false, follow: false } };

export default async function SenderPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PageShell>
      <SenderView token={token} />
    </PageShell>
  );
}
