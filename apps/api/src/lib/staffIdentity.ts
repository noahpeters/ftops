type StaffIdentity = { email: string; workspaceId?: string };

export const staffIdentity = new WeakMap<Request, StaffIdentity>();
