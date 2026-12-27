import React, { useEffect, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import { ROLE_MATERIAL_FILE_LIMIT, ROLE_MATERIAL_TEXT_LIMIT } from '@shared/contract/roleMaterials';
import type { RoleMaterial, RoleMaterialInput } from '@shared/contract/roleMaterials';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { Button, Input, Textarea } from '../../primitives';
import { SettingsSection } from '../settings/SettingsLayout';

const kinds = ['link', 'text', 'file'] as const;

function isMaterial(value: unknown): value is RoleMaterial {
  if (!value || typeof value !== 'object') return false;
  const { id, kind, title } = value as Partial<RoleMaterial>;
  return typeof id === 'string' && typeof title === 'string' && kind !== undefined && kinds.includes(kind);
}

async function encodeFile(file: File): Promise<string> {
  if (file.size === 0 || file.size > ROLE_MATERIAL_FILE_LIMIT) {
    throw new Error('ROLE_MATERIAL_INVALID_FILE');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

export function RoleMaterialsSection({ roleId }: { roleId: string }) {
  const { t } = useI18n();
  const copy = t.expert.materials;
  const [items, setItems] = useState<RoleMaterial[]>([]);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<RoleMaterial['kind']>('link');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const fileInput = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setBusy(true);
    void ipcService.invokeDomain<unknown>(IPC_DOMAINS.ROLES, 'listMaterials', { roleId })
      .then((materials) => {
        if (!active) return;
        if (Array.isArray(materials) && materials.every(isMaterial)) setItems(materials);
        else setError(true);
      })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [roleId]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(false);
    try {
      let material: RoleMaterialInput;
      if (kind === 'file') {
        if (!file) return;
        material = { kind, title: file.name, base64: await encodeFile(file) };
      } else {
        material = { kind, title, content };
      }
      const item = await ipcService.invokeDomain<unknown>(IPC_DOMAINS.ROLES, 'addMaterial', { roleId, material });
      if (!isMaterial(item)) throw new Error('ROLE_MATERIAL_INVALID_RESPONSE');
      setItems((current) => [...current, item]);
      setTitle('');
      setContent('');
      setFile(undefined);
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(false);
    try {
      const deleted = await ipcService.invokeDomain<boolean>(IPC_DOMAINS.ROLES, 'deleteMaterial', { roleId, id });
      if (deleted !== true) throw new Error('ROLE_MATERIAL_DELETE_FAILED');
      setItems((current) => current.filter((item) => item.id !== id));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection title={copy.heading} description={copy.description}>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
        setOpen(!open);
        setTitle('');
        setContent('');
        setFile(undefined);
        setError(false);
      }} aria-expanded={open}>
        {open ? copy.cancel : copy.add}
      </Button>
      {open && (
        <form className="mt-3 space-y-2" onSubmit={(event) => void add(event)}>
          <div className="flex gap-2" role="group" aria-label={copy.kind}>
            {kinds.map((option) => (
              <Button key={option} type="button" size="sm" variant={option === kind ? 'primary' : 'secondary'} aria-pressed={option === kind}
                onClick={() => {
                  if (option === kind) return;
                  setKind(option);
                  setContent('');
                  setFile(undefined);
                  setError(false);
                }} disabled={busy}>
                {copy[option]}
              </Button>
            ))}
          </div>
          {kind === 'file' ? (
            <>
              <Input ref={fileInput} type="file" aria-label={copy.file} className="hidden" disabled={busy}
                accept=".pdf,.txt,.md,.markdown,.csv,.json"
                onChange={(event) => { setFile(event.target.files?.[0]); setError(false); }} />
              <div className="flex items-center gap-3">
                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
                  {copy.choose}
                </Button>
                <span className="min-w-0 break-words text-sm" aria-live="polite">{file?.name ?? copy.formats}</span>
              </div>
            </>
          ) : (
            <>
              <Input aria-label={copy.title} placeholder={copy.title} required maxLength={255}
                disabled={busy} value={title} onChange={(event) => setTitle(event.target.value)} />
              {kind === 'link' ? (
                <Input type="url" aria-label={copy.link} placeholder="https://" required
                  disabled={busy} value={content} onChange={(event) => setContent(event.target.value)} />
              ) : (
                <Textarea aria-label={copy.text} placeholder={copy.text} required maxLength={ROLE_MATERIAL_TEXT_LIMIT}
                  disabled={busy} value={content} onChange={(event) => setContent(event.target.value)} />
              )}
            </>
          )}
          <Button size="sm" type="submit" disabled={busy || (kind === 'file' && !file)}>{copy.save}</Button>
        </form>
      )}
      {error && <p className="mt-2 text-sm text-badge-danger" role="alert">{copy.error}</p>}
      {items.length > 0 && (
        <ul className="mt-3 space-y-2">
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3">
              <span className="min-w-0 break-words text-sm">{item.title}</span>
              <Button size="sm" variant="secondary" disabled={busy}
                aria-label={copy.deleteLabel.replace('{title}', item.title)} onClick={() => void remove(item.id)}>
                {copy.delete}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
