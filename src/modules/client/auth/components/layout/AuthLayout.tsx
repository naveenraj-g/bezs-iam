import Image from "next/image";
import { PublicNavbar } from "@/modules/client/shared/navbar/PublicNavbar";
import {
  getServerSession,
  type TServerSession,
} from "@/modules/server/auth-provider/auth-server";

interface AuthLayoutProps {
  children: React.ReactNode;
}

export async function AuthLayout({ children }: AuthLayoutProps) {
  const session = await getServerSession();

  return (
    <div className="flex h-screen flex-col bg-background">
      <PublicNavbar session={session} />

      <div className="flex flex-1 min-h-0">
        {/* ── Left branding panel (desktop only) — always dark, independent of site theme ── */}
        <div className="relative hidden lg:flex lg:w-[480px] flex-shrink-0 min-h-0 flex-col justify-between overflow-hidden bg-neutral-950 p-12">
          <Image
            src="/auth-bg.png"
            alt=""
            fill
            priority
            sizes="480px"
            className="object-cover"
          />
          <div className="pointer-events-none absolute inset-0 bg-linear-to-t from-black/90 via-black/40 to-black/10" />

          {/* Top — logo */}
          <div className="relative z-10 flex items-center gap-2 text-sm font-semibold tracking-tight text-white">
            <Image
              src="/drgodly-logo.jpeg"
              alt="DrGodly logo"
              width={32}
              height={32}
              className="h-8 w-8 rounded-lg object-cover"
            />
            <span>DrGodly</span>
          </div>

          {/* Middle — tagline */}
          <div className="relative z-10 space-y-4">
            <h2 className="text-[2rem] font-bold leading-tight tracking-tight text-white">
              Connecting patients and doctors, securely.
            </h2>
            <p className="text-base leading-relaxed text-white/70">
              One trusted identity for consultations, records, and care —
              anywhere.
            </p>
          </div>

          {/* Bottom — copyright */}
          <p className="relative z-10 text-xs text-white/60">
            © {new Date().getFullYear()} DrGodly. All rights reserved.
          </p>
        </div>

        {/* ── Right form panel ── */}
        <div className="flex flex-1 min-h-0 flex-col items-center overflow-y-auto p-6 sm:p-10">
          <div className="my-auto w-full">{children}</div>
        </div>
      </div>
    </div>
  );
}
