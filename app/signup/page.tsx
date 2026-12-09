import SignUpPage from "./signup";
export const dynamic = "force-dynamic";
/** Phase 17 L1b: self-serve sign-up on Relay's own domain (docs/LAUNCH_STEP2.md); the host's /auth/signup-* answers 404 while it's off. */
export default function Page() {
  return <SignUpPage />;
}
