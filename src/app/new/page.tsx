import type { Metadata } from "next";
import { Suspense } from "react";
import { PageShell } from "@/components/ui";
import { NewGiftForm } from "./NewGiftForm";

export const metadata: Metadata = { title: "Send a gift" };

export default function NewGiftPage() {
  return (
    <PageShell>
      <Suspense fallback={<div className="skeleton h-96 w-full" />}>
        <NewGiftForm />
      </Suspense>
    </PageShell>
  );
}
