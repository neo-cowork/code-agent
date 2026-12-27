import * as fs from 'fs';
import * as path from 'path';

const reference = (id: number) => `material-00000000-0000-4000-8000-${String(id).padStart(12, '0')}.md`;

/** One intact role and one whose managed names are no longer regular files. */
export function createRoleMaterialFixture(configDir: string) {
  const [intact, damaged] = ['intact', 'damaged'].map((roleId) => {
    const role = path.join(configDir, 'roles', roleId);
    fs.mkdirSync(path.join(role, 'materials', 'item'), { recursive: true });
    fs.mkdirSync(path.join(role, 'memories'));
    return role;
  });
  const note = path.join(intact, 'memories', reference(1));
  const index = path.join(intact, 'MEMORY.md');
  const folder = path.join(damaged, 'memories', reference(2));
  fs.writeFileSync(note, 'note-secret');
  fs.writeFileSync(index, 'index-secret');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'child'), 'folder-secret');
  // The damaged role has no MEMORY.md. These links cannot be opened as references.
  fs.symlinkSync(configDir, path.join(damaged, 'memories', reference(3)));
  fs.symlinkSync(path.join(configDir, 'missing'), path.join(damaged, 'memories', reference(4)));
  fs.symlinkSync(reference(5), path.join(damaged, 'memories', reference(5)));
  return { note, index, folder, secrets: [note, index, path.join(folder, 'child')] };
}
