import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import Button from '../components/Button';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const { setToken } = useAuth();
  async function submit() {
    const res = await fetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email }) });
    const data = await res.json();
    setToken(data.token);
  }
  return (
    <form>
      <Button onClick={submit}>Sign in</Button>
    </form>
  );
}
