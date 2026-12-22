import { ClerkLoaded, ClerkLoading, SignIn } from "@clerk/react";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export function SignInPage() {
  return (
    <div className="dark min-h-[100dvh] flex items-center justify-center bg-background px-4 noise relative">
      <div className="absolute inset-0 aurora night-grid opacity-30 pointer-events-none" />
      <div className="relative z-10 w-full max-w-[440px]">
        <ClerkLoading><p className="text-center text-[#F7F2E8]">Loading sign-in…</p></ClerkLoading>
        <ClerkLoaded>
          <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />
        </ClerkLoaded>
      </div>
    </div>
  );
}
