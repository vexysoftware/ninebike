import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { api, describeError, finishPasswordSetup, HttpError, setDevToken, supabase } from '../api';
import { isDevAuth, useSession } from '../session';
import { Dialog, ErrorBox, Field, Loading, Status, useLoad } from '../components/ui';
import { ThemeToggle } from '../components/Shell';

export function LoginPage() {
  const { session, loading, reload } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && session) return <Navigate to="/app" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (isDevAuth) {
        const r = await api.publicPost<{ access_token: string }>('/api/v1/dev/login', { email });
        setDevToken(r.access_token);
      } else if (step === 'password') {
        const { error: err } = await supabase!.auth.signInWithPassword({ email, password });
        if (err) throw new Error('E-mail ou senha incorretos.');
        const { data } = await supabase!.auth.mfa.getAuthenticatorAssuranceLevel();
        if (data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2') {
          setStep('mfa');
          return;
        }
      } else {
        await verifyTotp(code);
      }
      // Confere a sessão no servidor e mostra o motivo se falhar (antes ficava em silêncio na tela de login).
      try {
        await api.get('/api/v1/session');
      } catch (err) {
        const code = (err as { code?: string }).code;
        const reason = (err as { details?: { reason?: string } }).details?.reason;
        const msg = code === 'AUTH_REQUIRED' && reason === 'invalid_token'
          ? 'Login aceito pelo Supabase, mas o servidor não validou o token (configuração SUPABASE_URL / SUPABASE_JWT_SECRET na Vercel).'
          : code === 'AUTH_REQUIRED'
          ? 'Login aceito, mas este usuário não tem acesso ao sistema (sem perfil cadastrado). Confira o e-mail do proprietário inicial ou peça um convite.'
          : code === 'DEPENDENCY_UNAVAILABLE' || code === 'INTERNAL_ERROR'
            ? `O servidor não conseguiu acessar o banco (${code}${reason ? ` · ${reason}` : ''}). Verifique NINEBIKE_API_DB_PASSWORD e o deploy.`
            : describeError(err);
        if (supabase) await supabase.auth.signOut();
        throw new Error(msg);
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error && !('code' in err) ? err.message : describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div style={{ position: 'fixed', top: 12, right: 12 }}><ThemeToggle /></div>
      <form className="card login-card" onSubmit={submit} noValidate>
        <div className="brand" style={{ padding: 0 }}><img src="/favicon.svg" alt="" className="brand-mark" /> Ninebike</div>
        <h1>Entrar</h1>
        {isDevAuth && (
          <div className="alert alert-warn"><strong>Ambiente local de desenvolvimento</strong>
            Login por e-mail sem senha, somente neste computador. Em homologação/produção o acesso usa Supabase Auth com conta individual.</div>
        )}
        {step === 'password' ? (
          <>
            <Field label="E-mail">{(p) => <input {...p} className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
            {!isDevAuth && (
              <Field label="Senha">{(p) => <input {...p} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
            )}
          </>
        ) : (
          <Field label="Código do aplicativo autenticador" help="6 dígitos do seu app (Google Authenticator, 1Password etc.).">
            {(p) => <input {...p} className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />}
          </Field>
        )}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Entrando…' : step === 'mfa' ? 'Confirmar código' : 'Entrar'}</button>
        <p className="subtle">O acesso é por convite. Peça ao proprietário da loja.</p>
      </form>
    </div>
  );
}

export async function verifyTotp(code: string) {
  if (!supabase) return;
  const { data } = await supabase.auth.mfa.listFactors();
  const factor = data?.totp.find((f) => f.status === 'verified');
  if (!factor) throw new Error('Nenhum segundo fator configurado. Ative em Configurações.');
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) throw new Error('Código inválido ou expirado.');
}

export function MfaPrompt({ open, onDone, onCancel }: { open: boolean; onDone: () => void; onCancel: () => void }) {
  return (
    <Dialog open={open} title="Confirme sua identidade" onClose={onCancel}>
      <DeviceConfirmation onDone={onDone} />
    </Dialog>
  );
}

export function DeviceConfirmationCard({ legacy }: { legacy: React.ReactNode }) {
  return <section className="card">
    <div className="card-head"><h2>Confirmação de segurança</h2></div>
    <DeviceConfirmation legacy={legacy} />
  </section>;
}

type DeviceState = { enrolled: boolean; accepts_code: boolean };
function DeviceConfirmation({ onDone, legacy }: { onDone?: () => void; legacy?: React.ReactNode }) {
  const factor = useLoad(() => api.get<DeviceState>('/api/v1/device-confirmation'), []);
  const { session } = useSession();
  const [busy, setBusy] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeFirst, setCodeFirst] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef(false);
  const cancelCeremony = useRef<(() => void) | null>(null);
  const supportsDevice = window.isSecureContext && typeof window.PublicKeyCredential === 'function';
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; cancelCeremony.current?.(); };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try { await action(); } catch (error) {
      if (error instanceof HttpError && error.details.reason === 'fresh_password') setNeedsPassword(true);
      else if (error instanceof HttpError && error.details.reason === 'existing_factor') {
        setCodeFirst(true);
        setErr('Confirme o código já cadastrado para vincular o dispositivo.');
      } else setErr(error instanceof Error ? error.message : describeError(error));
    } finally { setBusy(false); }
  }

  async function confirmDevice() {
    if (!factor.data) return;
    if (needsPassword) {
      if (!supabase || !session?.email) throw new Error('Entre novamente para cadastrar seu dispositivo.');
      const { data, error } = await supabase.auth.signInWithPassword({ email: session.email, password });
      setPassword('');
      if (error || data.user?.id !== session.user_id) throw new Error('Senha incorreta. Tente novamente.');
      setNeedsPassword(false);
    }
    const mode = factor.data.enrolled ? 'confirm' : 'register';
    const endpoint = '/api/v1/device-confirmation';
    const { startAuthentication, startRegistration, WebAuthnAbortService } = await import('@simplewebauthn/browser');
    cancelCeremony.current = () => WebAuthnAbortService.cancelCeremony();
    const response = mode === 'register'
      ? await registerDevice()
      : await authenticateDevice();
    if (!active.current || !response) return;
    await api.publicPost(`${endpoint}/verify`, { mode, response });
    if (!active.current) return;
    if (onDone) onDone();
    else {
      factor.setData({ ...factor.data, enrolled: true });
      setConfirmed(true);
    }

    async function registerDevice() {
      const optionsJSON = await api.publicPost<PublicKeyCredentialCreationOptionsJSON>(`${endpoint}/options`, { mode });
      if (active.current) return startRegistration({ optionsJSON });
    }

    async function authenticateDevice() {
      const optionsJSON = await api.publicPost<PublicKeyCredentialRequestOptionsJSON>(`${endpoint}/options`, { mode });
      if (active.current) return startAuthentication({ optionsJSON });
    }
  }

  if (factor.loading) return <Loading />;
  if (factor.error || !factor.data) return <ErrorBox error={factor.error ?? 'Não foi possível carregar a confirmação.'} onRetry={factor.reload} />;
  return (
    <div className="confirmation-methods">
      {!onDone && factor.data.enrolled && <div><Status tone="ok">Dispositivo vinculado</Status></div>}
      {supportsDevice ? <form onSubmit={(e) => { e.preventDefault(); void run(confirmDevice); }}>
        <p>Use a biometria ou o PIN deste aparelho para confirmar ações sensíveis.</p>
        {needsPassword && <Field label="Senha do Ninebike">{(p) => <input {...p} className="input" type="password" required autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>}
        <div><button className="btn btn-primary" disabled={busy || codeFirst}>{busy ? 'Aguarde…' : factor.data.enrolled ? 'Confirmar neste aparelho' : 'Vincular este aparelho'}</button></div>
      </form> : <p>Este navegador não oferece confirmação pelo dispositivo.</p>}
      {confirmed && <p role="status">Identidade confirmada por cinco minutos.</p>}
      {err && <div className="alert alert-danger" role="alert">{err}</div>}
      {factor.data.accepts_code && (onDone || codeFirst) && (codeFirst || !supportsDevice ? totpForm() : <details><summary>Usar código do autenticador</summary>{totpForm()}</details>)}
      {!factor.data.enrolled && legacy}
    </div>
  );

  function totpForm() {
    return <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
      await verifyTotp(code);
      if (!active.current) return;
      setCode('');
      if (codeFirst) setCodeFirst(false);
      else onDone?.();
    }); }}>
      <Field label="Código de 6 dígitos">{(p) => <input {...p} className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />}</Field>
      <div><button className="btn" disabled={busy}>Confirmar código</button></div>
    </form>;
  }
}

export function ActivateAccount() {
  const { session, reload, signOut } = useSession();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirmation) { setError('As senhas precisam ser iguais.'); return; }
    if (!supabase || busy) return;
    setBusy(true);
    setError('');
    try {
      const { error: authError } = await supabase.auth.updateUser({ password });
      if (authError) {
        setError('Não foi possível salvar a senha. Tente outra senha ou solicite um novo convite.');
        return;
      }
      finishPasswordSetup();
      await reload();
    } catch {
      setError('Falha ao conectar. Tente salvar a senha novamente.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="login-wrap">
    <form className="card login-card" onSubmit={submit}>
      <h1>Ativar conta</h1>
      <p className="muted">{session?.email}. Crie a senha para entrar no Ninebike.</p>
      <Field label="Nova senha" help="Use pelo menos 8 caracteres.">{(props) =>
        <input {...props} className="input" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
      <Field label="Confirmar senha">{(props) =>
        <input {...props} className="input" type="password" autoComplete="new-password" required minLength={8} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />}</Field>
      {error && <p className="alert alert-danger" role="alert">{error}</p>}
      <div className="form-actions"><button className="btn" type="button" onClick={() => void signOut()}>Sair</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando…' : 'Criar senha'}</button></div>
    </form>
  </div>;
}
