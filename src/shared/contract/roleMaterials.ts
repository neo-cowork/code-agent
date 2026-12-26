export const ROLE_MATERIAL_FILE_LIMIT = 5 * 1024 * 1024;
export const ROLE_MATERIAL_TEXT_LIMIT = 50_000;

export type RoleMaterialInput =
  | { kind: 'link' | 'text'; title: string; content: string }
  | { kind: 'file'; title: string; base64: string };

export interface RoleMaterial {
  id: string;
  kind: RoleMaterialInput['kind'];
  title: string;
}
