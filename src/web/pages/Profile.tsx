import { useEffect, useState } from 'react';
import { useSession } from '../session';
import { useCommand } from '../components/Shell';
import { Field, Icon, useToast } from '../components/ui';
import { PhotoCrop } from '../components/PhotoCrop';

export function ProfilePage() {
  const { session, reload } = useSession();
  const [name, setName] = useState(session?.name ?? '');
  const [file, setFile] = useState<File>();
  const cmd = useCommand();
  const toast = useToast();
  useEffect(() => { setName(session?.name ?? ''); }, [session?.name]);

  async function save(avatar?: string | null) {
    if (!name.trim() || cmd.busy) return false;
    const ok = await cmd.run('PATCH', '/api/v1/profile', { name: name.trim(), ...(avatar !== undefined && { avatar }) }, { success: 'Perfil atualizado.' });
    if (ok) await reload();
    return !!ok;
  }

  return <>
    <h1>Meu perfil</h1>
    <section className="card personal-profile">
      <div className="profile-photo-settings">
        {session?.avatar ? <img src={'data:image/webp;base64,' + session.avatar} alt="Minha foto" />
          : <span className="thumb"><Icon name="user" /></span>}
        <div>
          <label className="btn"><Icon name="upload" /> Alterar foto
            <input className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" disabled={cmd.busy}
              onChange={(e) => { const picked = e.target.files?.[0]; e.currentTarget.value = ''; if (picked && picked.size <= 20 * 1024 * 1024) setFile(picked); else if (picked) toast('Escolha uma imagem de até 20 MB.', 'error'); }} />
          </label>
          {session?.avatar && <button className="btn btn-ghost" disabled={cmd.busy} onClick={() => void save(null)}>Remover foto</button>}
        </div>
      </div>
      <form className="personal-profile-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Nome de exibição">{(props) => <input {...props} required maxLength={100} className="input" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="E-mail de acesso">{(props) => <input {...props} readOnly className="input" value={session?.email ?? ''} />}</Field>
        <div className="form-actions"><button className="btn btn-primary" disabled={cmd.busy || !name.trim() || name.trim() === session?.name}>{cmd.busy ? 'Salvando…' : 'Salvar nome'}</button></div>
      </form>
    </section>
    {file && <PhotoCrop file={file} size={256} onClose={() => setFile(undefined)} onSave={async (photo) => {
      const bytes = new Uint8Array(await photo.arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return save(btoa(binary));
    }} />}
  </>;
}
