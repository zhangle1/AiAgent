import type { Metadata } from "next";
import { PublicSessionShare } from "@/components/chat/PublicSessionShare";

export const metadata: Metadata = {
  title: "坤伴会话分享",
  description: "查看坤伴的已分享回答。",
  robots: { index: false, follow: false, noarchive: true },
  referrer: "no-referrer",
};

export default async function ChatSharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PublicSessionShare key={token} token={token} />;
}
