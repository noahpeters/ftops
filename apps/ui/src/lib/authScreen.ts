import type { AuthScreen } from "../types/authScreen";

export const authScreenRouteId = "routes/auth-screen";

export const authScreenTitle: Record<AuthScreen["kind"], string> = {
  "sign-in": "Sign in",
  choose: "Choose a workspace",
  handoff: "Continue signing in",
  "sign-out": "Sign out",
  "signed-out": "Signed out",
  denied: "Sign-in denied",
};
