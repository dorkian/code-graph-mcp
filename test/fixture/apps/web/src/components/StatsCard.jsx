import Button from './Button';
export default function StatsCard({ title }) {
  return (
    <div>
      <h3>{title}</h3>
      <Button>refresh</Button>
    </div>
  );
}
