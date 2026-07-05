import api from '../hooks/apiClient';

export default function UserProfile({ id }) {
  async function load() {
    const user = await api.get(`${import.meta.env.VITE_API}/users/${id}`);
    await api.delete(`/users/${id}/sessions`);
    return user.data;
  }
  return <section>profile</section>;
}
