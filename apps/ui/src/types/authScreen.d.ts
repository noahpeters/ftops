export type AuthScreen =
  | { kind: "sign-in"; next: string; invalid?: boolean }
  | { kind: "choose"; options: Array<{ id: string; name: string }> }
  | { kind: "handoff"; target: string }
  | { kind: "sign-out" }
  | { kind: "signed-out" }
  | { kind: "denied" };

export type AuthPage = {
  screen: AuthScreen;
  status?: number;
  cookies?: string[];
};
