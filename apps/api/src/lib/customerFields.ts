export const STATUSES = ["lead", "active", "completed", "archived"];
export const CONTACT_STATUSES = ["active", "inactive", "archived"];
export const ADDRESS_TYPES = ["billing", "shipping", "project_site", "other"];

export function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
