import { z } from 'zod';
import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '../services/roleAssets/roleMaterials';

const role = z.object({ roleId: z.string() });
const material = z.union([
  z.object({ kind: z.enum(['link', 'text']), title: z.string(), content: z.string() }),
  z.object({ kind: z.literal('file'), title: z.string(), base64: z.string() }),
]);

export const roleMaterialHandlers = {
  listMaterials: async (_ctx: void, payload: unknown) => ({
    success: true,
    data: await listRoleMaterials(role.parse(payload).roleId),
  }),
  addMaterial: async (_ctx: void, payload: unknown) => {
    const input = role.extend({ material }).parse(payload);
    return { success: true, data: await addRoleMaterial(input.roleId, input.material) };
  },
  deleteMaterial: async (_ctx: void, payload: unknown) => {
    const { roleId, id } = role.extend({ id: z.string() }).parse(payload);
    return { success: true, data: await deleteRoleMaterial(roleId, id) };
  },
};
