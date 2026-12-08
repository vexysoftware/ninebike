import { useState } from 'react';
import { api, describeError } from '../api';
import { useCommand } from '../components/Shell';
import { Dialog, ErrorBox, Field, Loading, useLoad } from '../components/ui';
import { useSession } from '../session';

const FIELDS = [
  ['name', 'Nome', 200], ['department', 'Departamento', 120], ['email', 'E-mail', 320],
  ['phone', 'Telefone', 80], ['extension', 'Ramal', 40],
] as const;
type Person = Record<(typeof FIELDS)[number][0], string | null> & { id: string; version: number };

export function ContactAssociates({ contactId, supplier }: { contactId: string; supplier: boolean }) {
  const path = `/api/v1/contacts/${contactId}/associates`;
  const list = useLoad(() => api.get<Person[]>(path), [path]);
  const [editing, setEditing] = useState<Person | null | undefined>(undefined);
  const [removing, setRemoving] = useState<Person | null>(null);
  const cmd = useCommand();
  const { can } = useSession();
  const mayEdit = can('crm.write') && (!supplier || can('suppliers.write'));
  function close() { cmd.reset(); setEditing(undefined); setRemoving(null); }
  return <section className="card">
    <div className="card-head"><h2>Pessoas vinculadas</h2>{mayEdit && <button className="btn btn-sm" onClick={() => setEditing(null)}>Adicionar pessoa</button>}</div>
    {list.loading ? <Loading rows={1} /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> :
      !list.data?.length ? <p className="subtle">Nenhuma pessoa vinculada.</p> :
        <ul className="timeline">{list.data.map((person) => <li key={person.id}>
          <span className="dot" /><div><strong>{person.name}</strong>
            <div className="subtle">{[person.department, person.email, person.phone, person.extension && `Ramal ${person.extension}`].filter(Boolean).join(' · ')}</div>
            {mayEdit && <div className="unit-row"><button className="btn btn-ghost btn-sm" onClick={() => setEditing(person)}>Editar pessoa</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setRemoving(person)}>Remover vínculo</button></div>}
          </div>
        </li>)}</ul>}
    {editing !== undefined && <Dialog open title={editing ? 'Editar pessoa vinculada' : 'Adicionar pessoa vinculada'} onClose={close}>
      <form className="form-grid" onSubmit={async (event) => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget));
        const result = editing
          ? await cmd.run('PATCH', `${path}/${editing.id}`, { ...values, expected_version: editing.version }, { success: 'Pessoa atualizada.' })
          : await cmd.run('POST', path, values, { success: 'Pessoa vinculada.' });
        if (result) { close(); list.reload(); }
      }}>
        {FIELDS.map(([key, label, maxLength]) => <Field key={key} label={label} optional={key !== 'name'}>{(p) =>
          <input {...p} className="input" name={key} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
            defaultValue={editing?.[key] ?? ''} maxLength={maxLength} required={key === 'name'} />}</Field>)}
        {cmd.error != null && <div className="alert alert-danger field-span" role="alert">{describeError(cmd.error)}</div>}
        <div className="form-actions field-span"><button type="button" className="btn" onClick={close}>Voltar</button>
          <button className="btn btn-primary" disabled={cmd.busy}>Salvar pessoa</button></div>
      </form>
    </Dialog>}
    {removing && <Dialog open title="Remover vínculo" onClose={close}>
      <p>Remover {removing.name} das pessoas vinculadas a este contato?</p>
      {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
      <div className="form-actions"><button className="btn" onClick={close}>Voltar</button>
        <button className="btn btn-danger" disabled={cmd.busy} onClick={async () => {
          if (await cmd.run('POST', `${path}/${removing.id}/removal`, { expected_version: removing.version }, { success: 'Vínculo removido.' })) {
            close(); list.reload();
          }
        }}>Remover vínculo</button></div>
    </Dialog>}
  </section>;
}
