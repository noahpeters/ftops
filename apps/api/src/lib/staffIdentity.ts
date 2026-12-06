type StaffIdentity = { email: string; workspaceId?: string; native?: boolean };

export const staffIdentity = new WeakMap<Request, StaffIdentity>();
