import axios from 'axios';
import StatsCard from '../components/StatsCard';

export default function Dashboard() {
  async function load() {
    const stats = await axios.get('/api/stats');
    return stats.data;
  }
  return (
    <div>
      <StatsCard title="Revenue" />
      <StatsCard title="Users" />
    </div>
  );
}
