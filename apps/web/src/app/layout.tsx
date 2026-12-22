import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: "Redisn't — Redis, but it's Minecraft's problem now",
  description:
    'A Redis implementation rebuilt from scratch using Minecraft chests and barrels as the authoritative physical storage medium, operated by autonomous Mineflayer workers.'
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-slate-950 text-slate-100 antialiased">{children}</body>
    </html>
  );
}
