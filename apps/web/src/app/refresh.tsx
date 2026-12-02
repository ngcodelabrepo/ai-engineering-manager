"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reloads the page every few seconds while agents are still working. */
export function RefreshWhileGenerating() {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
