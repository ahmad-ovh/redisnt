import type { Metadata } from 'next';
import { Space_Grotesk, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap'
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap'
});

export const metadata: Metadata = {
  title: "Redisn't — Redis, backed by Minecraft",
  description:
    'Redis rebuilt from scratch using Minecraft chests and barrels as the authoritative physical storage medium, operated by autonomous Mineflayer workers.'
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${spaceGrotesk.variable} ${jetbrainsMono.variable} dark`}>
      <body className="bg-[#0c0b0a] font-sans text-[#f3efe8] antialiased">{children}</body>
    </html>
  );
}
