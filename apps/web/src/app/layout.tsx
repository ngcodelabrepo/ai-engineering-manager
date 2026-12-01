import type { ReactNode } from "react";

export const metadata = {
  title: "AI Engineering Manager",
  description: "Autonomous AI software development organisation",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
